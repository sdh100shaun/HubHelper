/**
 * Unit tests for ComplianceReporter.
 *
 * Focused on the not-assessed handling added so that Copilot controls (which
 * return no issues when Copilot data is absent) are no longer reported as
 * compliant.
 */

import { describe, expect, it } from '@jest/globals';
import type { PolicyEngineResult } from '../policy/engine.js';
import type { ResolvedControl, ResolvedPolicy } from '../policy/types.js';
import { ComplianceReporter } from '../reporters/compliance-reporter.js';

function control(id: string, mappings: Record<string, string[]>): ResolvedControl {
  return {
    id,
    statement: `Control ${id}`,
    family: 'test',
    evaluator: { kind: 'github.copilot', detector: 'copilot-idle-seat' },
    parameters: [],
    severity: 'medium',
    mappings,
    state: 'active',
    enabled: true,
  };
}

function engineResult(
  controls: ResolvedControl[],
  notAssessedControlIds: string[]
): PolicyEngineResult {
  const policy: ResolvedPolicy = {
    metadata: { catalogVersion: '1', profileVersion: '1', profileTitle: 'test' },
    controls,
    scope: { 'lookback-days': 30 },
    reporting: { formats: ['json'], 'include-recommendations': true },
  };
  return {
    issues: [],
    reviewIssues: [],
    classifiedItems: [],
    notAssessedControlIds,
    statistics: {
      controlsEvaluated: controls.length,
      totalIssues: 0,
      issuesBySeverity: { critical: 0, high: 0, medium: 0, low: 0 },
      executionTimeMs: 0,
    },
    policy,
  };
}

describe('ComplianceReporter', () => {
  it('marks controls listed in notAssessedControlIds as not-applicable', () => {
    const reporter = new ComplianceReporter();
    const controls = [
      control('HH-GH-001', { 'NIST-800-53': ['AC-1'] }),
      control('HH-GH-011', { 'NIST-800-53': ['AC-2'] }),
    ];
    const reports = reporter.generateReport(engineResult(controls, ['HH-GH-011']));
    const nist = reports['NIST-800-53'];

    expect(nist.statistics).toEqual({
      total: 2,
      compliant: 1,
      nonCompliant: 0,
      notApplicable: 1,
    });
    expect(nist.controls.find((c) => c.id === 'HH-GH-011')?.status).toBe('not-applicable');
    expect(nist.controls.find((c) => c.id === 'HH-GH-001')?.status).toBe('compliant');
  });

  it('excludes not-assessed controls from the headline compliance rate', () => {
    const reporter = new ComplianceReporter();
    // 1 compliant, 1 not-assessed — pre-fix this would report 100% / 2 = 100%.
    // Correct behaviour: 1 / 1 = 100% among assessed, but the summary surfaces
    // the "Not Assessed" count so the rate cannot silently include them.
    const reports = reporter.generateReport(
      engineResult(
        [
          control('HH-GH-001', { 'NIST-800-53': ['AC-1'] }),
          control('HH-GH-011', { 'NIST-800-53': ['AC-2'] }),
        ],
        ['HH-GH-011']
      )
    );
    const text = reporter.generateTextSummary(reports);
    expect(text).toContain('Not Assessed: 1');
    expect(text).toContain('Compliance Rate: 100.0%');
  });

  it('reports 0% compliance rate when every mapped control is not-assessed', () => {
    const reporter = new ComplianceReporter();
    const reports = reporter.generateReport(
      engineResult([control('HH-GH-011', { 'NIST-800-53': ['AC-2'] })], ['HH-GH-011'])
    );
    const text = reporter.generateTextSummary(reports);
    // Pre-fix, zero issues ⇒ 100% compliance even without Copilot data.
    // Now, no assessed controls ⇒ 0% (rather than NaN / misleading 100%).
    expect(text).toContain('Not Assessed: 1');
    expect(text).toContain('Compliance Rate: 0.0%');
  });
});
