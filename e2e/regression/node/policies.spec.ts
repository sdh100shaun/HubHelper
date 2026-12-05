import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { PolicyEngine } from '../../../src/policy/index.js';
import { ComplianceReporter } from '../../../src/reporters/compliance-reporter.js';
import { SarifReporter } from '../../../src/reporters/sarif-reporter.js';

const POLICIES = resolve(import.meta.dirname, '../../../policies');
const profiles = readdirSync(POLICIES).filter((f) => f.endsWith('.yaml') && f !== 'catalog.yaml');

test('bundled profiles are present', () => {
  for (const p of ['default.yaml', 'strict.yaml', 'copilot.yaml']) {
    expect(profiles).toContain(p);
  }
});

for (const profile of profiles) {
  test.describe(`profile ${profile}`, () => {
    test('loads and evaluates empty data without findings or crashes', async () => {
      const engine = new PolicyEngine();
      await engine.loadPolicy(resolve(POLICIES, profile));
      const result = await engine.evaluate([], [], []);
      expect(result.issues).toEqual([]);
    });

    test('SARIF output is a valid 2.1.0 log', async () => {
      const engine = new PolicyEngine();
      await engine.loadPolicy(resolve(POLICIES, profile));
      const sarif = new SarifReporter().generateSarif(await engine.evaluate([], [], []));
      expect(sarif.version).toBe('2.1.0');
      expect(sarif.runs).toHaveLength(1);
      expect(JSON.parse(new SarifReporter().toString(await engine.evaluate([], [], [])))).toEqual(
        sarif
      );
    });

    test('compliance report renders in every format', async () => {
      const engine = new PolicyEngine();
      await engine.loadPolicy(resolve(POLICIES, profile));
      const reporter = new ComplianceReporter();
      const reports = reporter.generateReport(await engine.evaluate([], [], []));
      expect(typeof reporter.generateTextSummary(reports)).toBe('string');
      expect(typeof reporter.generateMarkdown(reports)).toBe('string');
      expect(reporter.generateHTML(reports)).toContain('<html');
    });
  });
}

test('evaluating before loading a policy throws', async () => {
  await expect(new PolicyEngine().evaluate([], [], [])).rejects.toThrow(/Policy not loaded/);
});

test('a missing profile file is rejected', async () => {
  await expect(new PolicyEngine().loadPolicy(resolve(POLICIES, 'nope.yaml'))).rejects.toThrow();
});
