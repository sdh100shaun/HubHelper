import { decodeFileContent } from '../services/actions/file-content.js';
import type { SecurityIssue } from '../types/index.js';
import { getFindingSubject } from '../utils/finding-identity.js';
import { terminalSafe } from '../utils/terminal-text.js';

describe('decodeFileContent', () => {
  it.each([
    [{ content: Buffer.from('hi').toString('base64'), encoding: 'base64' }, { text: 'hi' }],
    [{ content: 'plain', encoding: 'utf-8' }, { text: 'plain' }],
    [{ content: '', encoding: 'none', size: 2_000_000 }, { tooLarge: true }],
    [{ content: '', encoding: 'base64', size: 10 }, { tooLarge: true }],
    [{ content: '', encoding: 'base64', size: 0 }, { text: '' }],
    [[{ path: 'a' }], undefined],
    [{ type: 'dir' }, undefined],
    [null, undefined],
  ])('decodes %p', (data, expected) => {
    expect(decodeFileContent(data)).toEqual(expected);
  });
});

describe('terminalSafe', () => {
  it('replaces control characters, including 8-bit CSI, and keeps other text', () => {
    expect(terminalSafe('a\u001b[2Jb\u009b1Ac\nd\u007f é')).toBe('a?[2Jb?1Ac?d? é');
  });
});

describe('finding subjects', () => {
  it('uses the subject an evaluator sets, so findings in one repository differ', () => {
    const issue = (details: Record<string, unknown>) =>
      ({
        type: 'action-supply-chain-risk',
        repository: 'acme/api',
        details,
      }) as unknown as SecurityIssue;
    expect(getFindingSubject(issue({ finding_subject: 'action:a/b@v1', workflow_path: 'x' }))).toBe(
      'action:a/b@v1'
    );
    expect(getFindingSubject(issue({}))).toBe('repository');
  });
});
