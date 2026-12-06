import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  getControlId,
  getFindingFingerprint,
  UNKNOWN_CONTROL_ID,
} from '../../../src/utils/finding-identity.js';
import { escapeHtml, sanitizeUrl } from '../../../src/utils/html-sanitizer.js';
import {
  validateDays,
  validateGitHubToken,
  validateOrganizationName,
} from '../../../src/utils/input-validator.js';
import { isPathSafe, validateFilePath } from '../../../src/utils/path-validator.js';
import {
  hasConfirmedNoExternalApproval,
  hasExternalApproval,
  isSelfMerged,
  pullRequestKey,
} from '../../../src/utils/security-utils.js';
import { createResultWithIssues } from '../../fixtures/mock-analysis-results.js';

test.describe('html-sanitizer', () => {
  test('escapeHtml escapes markup characters', () => {
    expect(escapeHtml('<script>"a"&\'b\'</script>')).not.toMatch(/[<>"']/);
    expect(escapeHtml('<b>')).toBe('&lt;b&gt;');
  });

  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'JaVaScRiPt:1']) {
    test(`sanitizeUrl neutralises ${bad}`, () => {
      expect(sanitizeUrl(bad)).not.toMatch(/^(javascript|data|vbscript):/i);
    });
  }

  test('sanitizeUrl keeps https URLs', () => {
    expect(sanitizeUrl('https://github.com/acme/api')).toBe('https://github.com/acme/api');
  });
});

test.describe('input-validator', () => {
  for (const ok of ['acme', 'my-org', 'a1']) {
    test(`org "${ok}" is valid`, () => {
      expect(validateOrganizationName(ok).valid).toBe(true);
    });
  }
  for (const bad of ['', '-bad', 'bad-', 'has space', 'a'.repeat(40), 'x/y', undefined, 5]) {
    test(`org ${JSON.stringify(bad)} is invalid`, () => {
      expect(validateOrganizationName(bad).valid).toBe(false);
    });
  }
  test('org is trimmed', () => {
    expect(validateOrganizationName('  acme ').sanitized).toBe('acme');
  });

  test('days accepts positive integers and rejects junk', () => {
    expect(validateDays('30').valid).toBe(true);
    for (const bad of [undefined, null, {}, 'abc', '-1', '0']) {
      expect(validateDays(bad).valid).toBe(false);
    }
  });

  test('token validation rejects empty and too-short tokens', () => {
    expect(validateGitHubToken('').valid).toBe(false);
    expect(validateGitHubToken('abc').valid).toBe(false);
    expect(validateGitHubToken(`ghp_${'a'.repeat(36)}`).valid).toBe(true);
  });
});

test.describe('path-validator', () => {
  test('accepts files inside the allowed dir and creates parents', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pv-'));
    try {
      const p = validateFilePath('out/report.json', { allowedDir: dir });
      expect(p).toBe(join(dir, 'out', 'report.json'));
      expect(existsSync(join(dir, 'out'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects traversal, null bytes, and bad extensions', () => {
    const opts = { allowedDir: tmpdir(), createDirIfMissing: false };
    expect(() => validateFilePath('../x.json', opts)).toThrow(/path traversal/);
    expect(() => validateFilePath('a\0.json', opts)).toThrow(/null byte/);
    expect(() => validateFilePath('a.exe', opts)).toThrow(/Invalid file extension/);
    expect(() => validateFilePath('', opts)).toThrow();
  });

  test('isPathSafe never throws', () => {
    expect(isPathSafe('../../x.json', { allowedDir: tmpdir() })).toBe(false);
  });
});

test.describe('finding identity', () => {
  test('unknown issue types map to the unknown control id', () => {
    expect(getControlId('definitely-not-a-type')).toBe(UNKNOWN_CONTROL_ID);
  });

  test('fingerprints are stable and distinct per finding', () => {
    const issues = createResultWithIssues().issues;
    const prints = issues.map(getFindingFingerprint);
    expect(prints).toEqual(issues.map(getFindingFingerprint));
    expect(new Set(prints).size).toBe(new Set(issues.map((i) => JSON.stringify(i))).size);
  });
});

test.describe('security-utils', () => {
  test('isSelfMerged', () => {
    expect(isSelfMerged({ author: 'a', merged_by: 'a' })).toBe(true);
    expect(isSelfMerged({ author: 'a', merged_by: 'b' })).toBe(false);
    expect(isSelfMerged({ author: 'a', merged_by: null })).toBe(false);
  });

  test('approval helpers distinguish unknown from none', () => {
    expect(hasExternalApproval({ approved_by: ['x'] })).toBe(true);
    expect(hasExternalApproval({ approved_by: [] })).toBe(false);
    expect(hasConfirmedNoExternalApproval({ approved_by: [] })).toBe(true);
    expect(hasConfirmedNoExternalApproval({})).toBe(false);
  });

  test('pullRequestKey combines repo and number', () => {
    expect(pullRequestKey('acme/api', 7)).toContain('acme/api');
    expect(pullRequestKey('acme/api', 7)).toContain('7');
  });
});
