import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { CSVReporter } from '../../../src/reporters/csv-reporter.js';
import { JSON_SCHEMA_VERSION, JSONReporter } from '../../../src/reporters/json-reporter.js';
import { MarkdownReporter } from '../../../src/reporters/markdown-reporter.js';
import type { ListReport } from '../../../src/types/index.js';
import {
  createMockAnalysisResult,
  createResultWithIssues,
} from '../../fixtures/mock-analysis-results.js';

const withTmp = <T>(fn: (dir: string) => T): T => {
  const dir = mkdtempSync(join(tmpdir(), 'rep-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const listReport = (): ListReport =>
  ({
    list: 'core',
    generated: '2026-01-01T00:00:00.000Z',
    summary: {
      totalRepos: 2,
      actionsEnabled: 1,
      securityEnabled: 1,
      totalIssues: 3,
      criticalIssues: 1,
      highIssues: 1,
    },
    repositories: [
      {
        full_name: 'acme/api',
        url: 'https://github.com/acme/api',
        actions_enabled: true,
        security_enabled: false,
        security_issues: 3,
        last_activity: '2026-01-01',
      },
      {
        full_name: 'acme/we,ird"name',
        url: 'https://github.com/acme/web',
        actions_enabled: false,
        security_enabled: true,
        security_issues: 0,
        last_activity: 'never',
      },
    ],
    recommendations: ['Enable Actions'],
  }) as unknown as ListReport;

test.describe('JSON reporter', () => {
  test('adds schema version, timestamp, control ids and fingerprints', () => {
    withTmp((dir) => {
      const file = join(dir, 'out.json');
      const result = createResultWithIssues();
      new JSONReporter().saveToFile(result, file);
      const out = JSON.parse(readFileSync(file, 'utf-8'));
      expect(out.schema_version).toBe(JSON_SCHEMA_VERSION);
      expect(Number.isNaN(Date.parse(out.generated_at))).toBe(false);
      expect(out.issues).toHaveLength(result.issues.length);
      for (const issue of out.issues) {
        expect(issue.control_id).toMatch(/^HH-/);
        expect(issue.fingerprint).toBeTruthy();
      }
    });
  });

  test('list reports pass through without issue identity', () => {
    withTmp((dir) => {
      const file = join(dir, 'list.json');
      new JSONReporter().saveToFile(listReport(), file);
      const out = JSON.parse(readFileSync(file, 'utf-8'));
      expect(out.list).toBe('core');
      expect(out.schema_version).toBe(JSON_SCHEMA_VERSION);
    });
  });

  test('output is deterministic apart from the timestamp', () => {
    withTmp((dir) => {
      const reporter = new JSONReporter();
      const result = createResultWithIssues();
      reporter.saveToFile(result, join(dir, 'a.json'));
      reporter.saveToFile(result, join(dir, 'b.json'));
      const [a, b] = ['a', 'b'].map((n) =>
        JSON.parse(readFileSync(join(dir, `${n}.json`), 'utf-8'))
      );
      a.generated_at = b.generated_at = '';
      expect(a).toEqual(b);
    });
  });
});

test.describe('CSV reporter', () => {
  test('header, rows and escaping', () => {
    const lines = new CSVReporter().generateCSV(listReport()).split('\n');
    expect(lines[0]).toBe(
      'Repository,URL,Actions Enabled,Security Enabled,Security Issues,Last Activity'
    );
    expect(lines[1]).toBe('acme/api,https://github.com/acme/api,Yes,No,3,2026-01-01');
    expect(lines[2]).toBe('"acme/we,ird""name",https://github.com/acme/web,No,Yes,0,never');
  });
});

test.describe('Markdown reporter', () => {
  test('analysis report is markdown and includes issues', () => {
    const result = createResultWithIssues();
    const md = new MarkdownReporter().generateAnalysisReport(result);
    expect(md).toMatch(/^#\s/m);
    expect(md).toContain(result.issues[0].repository);
  });

  test('AI insights are included when provided', () => {
    const md = new MarkdownReporter().generateAnalysisReport(
      createMockAnalysisResult({}),
      'UNIQUE-INSIGHT-TEXT'
    );
    expect(md).toContain('UNIQUE-INSIGHT-TEXT');
  });

  test('list report includes repositories', () => {
    const md = new MarkdownReporter().generateMarkdown(listReport());
    expect(md).toContain('acme/api');
    expect(md).toContain('core');
  });

  test('saveAnalysisToFile writes the file', () => {
    withTmp((dir) => {
      const file = join(dir, 'a.md');
      new MarkdownReporter().saveAnalysisToFile(createResultWithIssues(), file);
      expect(readFileSync(file, 'utf-8').length).toBeGreaterThan(50);
    });
  });
});
