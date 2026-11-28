import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { MarkdownReporter } from '../reporters/markdown-reporter';
import type { AnalysisResult, SecurityIssue } from '../types/index';

describe('MarkdownReporter (analyze)', () => {
  let reporter: MarkdownReporter;
  const testFilePath = join(process.cwd(), 'test-analysis.md');

  beforeEach(() => {
    reporter = new MarkdownReporter();
    if (existsSync(testFilePath)) unlinkSync(testFilePath);
  });

  afterEach(() => {
    if (existsSync(testFilePath)) unlinkSync(testFilePath);
  });

  const makeResult = (issues: SecurityIssue[] = []): AnalysisResult => ({
    summary: 'Analyzed 10 repositories and 50 pull requests',
    issues,
    recommendations: ['Enable branch protection', 'Require reviews'],
    statistics: {
      total_repos: 10,
      total_prs: 50,
      self_merges: 5,
      security_prs: 3,
      repos_with_disabled_actions: 2,
      paused_workflows: 1,
      disabled_workflows: 1,
    },
  });

  const makeIssue = (overrides: Partial<SecurityIssue> = {}): SecurityIssue => ({
    type: 'self-merge',
    severity: 'high',
    repository: 'test/repo',
    description: 'Self-merged PR',
    details: {},
    detected_at: '2026-11-28T12:00:00Z',
    ...overrides,
  });

  describe('generateAnalysisReport', () => {
    it('renders title, summary, and statistics for a zero-issue result', () => {
      const md = reporter.generateAnalysisReport(makeResult());

      expect(md).toContain('# HubHelper Security Analysis');
      expect(md).toContain('Analyzed 10 repositories and 50 pull requests');
      expect(md).toContain('**Total repositories:** 10');
      expect(md).toContain('**Self-merges:** 5');
      expect(md).toContain('No security issues detected.');
    });

    it('includes the AI executive summary when aiInsights is provided', () => {
      const md = reporter.generateAnalysisReport(
        makeResult(),
        'Weekly trend: critical PRs dropped'
      );

      expect(md).toContain('## AI Executive Summary');
      expect(md).toContain('Weekly trend: critical PRs dropped');
    });

    it('omits the AI section when aiInsights is empty or whitespace', () => {
      const md = reporter.generateAnalysisReport(makeResult(), '   ');
      expect(md).not.toContain('## AI Executive Summary');
    });

    it('sorts issues by severity (critical first) and renders a table', () => {
      const result = makeResult([
        makeIssue({ severity: 'low', repository: 'a/low', description: 'low issue' }),
        makeIssue({ severity: 'critical', repository: 'a/crit', description: 'crit issue' }),
        makeIssue({ severity: 'medium', repository: 'a/med', description: 'med issue' }),
      ]);

      const md = reporter.generateAnalysisReport(result);

      expect(md).toContain('## Top Issues (3 of 3)');
      expect(md).toContain('| Severity | Type | Repository | Description |');
      const critIdx = md.indexOf('a/crit');
      const medIdx = md.indexOf('a/med');
      const lowIdx = md.indexOf('a/low');
      expect(critIdx).toBeGreaterThan(0);
      expect(critIdx).toBeLessThan(medIdx);
      expect(medIdx).toBeLessThan(lowIdx);
    });

    it('caps the issue table at 20 rows and reports the total', () => {
      const issues: SecurityIssue[] = Array.from({ length: 25 }, (_, i) =>
        makeIssue({ repository: `org/repo-${i}`, description: `issue ${i}` })
      );
      const md = reporter.generateAnalysisReport(makeResult(issues));

      expect(md).toContain('## Top Issues (20 of 25)');
      expect(md).toContain('org/repo-0');
      expect(md).not.toContain('org/repo-24');
    });

    it('escapes pipe and newline characters in issue descriptions', () => {
      const md = reporter.generateAnalysisReport(
        makeResult([makeIssue({ description: 'has | pipe\nand newline' })])
      );
      expect(md).toContain('has \\| pipe and newline');
      expect(md).not.toMatch(/\|\s+\|\s+pipe\n/);
    });

    it('counts issues per severity bucket', () => {
      const result = makeResult([
        makeIssue({ severity: 'critical' }),
        makeIssue({ severity: 'critical' }),
        makeIssue({ severity: 'high' }),
        makeIssue({ severity: 'low' }),
      ]);

      const md = reporter.generateAnalysisReport(result);

      expect(md).toContain('**Critical:** 2');
      expect(md).toContain('**High:** 1');
      expect(md).toContain('**Medium:** 0');
      expect(md).toContain('**Low:** 1');
    });

    it('omits the Recommendations section when there are none', () => {
      const result = makeResult();
      result.recommendations = [];
      const md = reporter.generateAnalysisReport(result);
      expect(md).not.toContain('## Recommendations');
    });
  });

  describe('saveAnalysisToFile', () => {
    it('writes the generated markdown to disk', () => {
      reporter.saveAnalysisToFile(makeResult(), testFilePath, 'Summary line');

      expect(existsSync(testFilePath)).toBe(true);
      const contents = readFileSync(testFilePath, 'utf-8');
      expect(contents).toContain('# HubHelper Security Analysis');
      expect(contents).toContain('Summary line');
    });
  });
});
