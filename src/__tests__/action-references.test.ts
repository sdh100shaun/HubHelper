import {
  actionKey,
  actionName,
  compositeActionUses,
  fullVersion,
  isShaRef,
  parseActionReference,
  resolveVersion,
} from '../services/actions/action-references.js';

const SHA = 'a'.repeat(40);

describe('parseActionReference', () => {
  it.each([
    [
      'actions/checkout@v4',
      { owner: 'actions', repo: 'checkout', path: undefined, ref: 'v4', isWorkflow: false },
    ],
    [
      ` github/codeql-action/init@${SHA} `,
      { owner: 'github', repo: 'codeql-action', path: 'init', ref: SHA, isWorkflow: false },
    ],
    [
      'acme/.github/.github/workflows/sbom.yml@main',
      {
        owner: 'acme',
        repo: '.github',
        path: '.github/workflows/sbom.yml',
        ref: 'main',
        isWorkflow: true,
      },
    ],
    [
      'acme/tools/sub/@v1',
      { owner: 'acme', repo: 'tools', path: 'sub', ref: 'v1', isWorkflow: false },
    ],
  ])('parses %p', (uses, expected) => {
    expect(parseActionReference(uses)).toEqual(expected);
  });

  it.each([
    './.github/actions/local',
    'docker://alpine:3.20',
    'actions/checkout',
    'actions/checkout@',
    'owner/..@v1',
    'acme/tools/../../etc@v1',
    'acme/tools//x@v1',
    'not a reference',
  ])('ignores %p', (uses) => {
    expect(parseActionReference(uses)).toBeUndefined();
  });
});

describe('action names and versions', () => {
  it('names actions without regard to the case of owner and repository', () => {
    const reference = parseActionReference(`Actions/Checkout/Sub@${SHA}`);
    if (!reference) throw new Error('expected a reference');
    expect(actionName(reference)).toBe('actions/checkout/Sub');
    expect(actionKey(reference)).toBe(`actions/checkout/Sub@${SHA}`);
    expect(isShaRef(reference)).toBe(true);
  });

  it('reads full versions only', () => {
    expect(fullVersion('v1.2.3')).toBe('1.2.3');
    expect(fullVersion('1.2.3')).toBe('1.2.3');
    expect(fullVersion('v1')).toBeUndefined();
    expect(fullVersion('v1.2.3-beta')).toBeUndefined();
  });

  it('resolves a SHA or a moving tag to the highest release on the same commit', () => {
    const tags = [
      { name: 'v4', sha: SHA },
      { name: 'v4.1.9', sha: SHA },
      { name: 'v4.1.10', sha: SHA.toUpperCase() },
      { name: 'v3.0.0', sha: 'b'.repeat(40) },
    ];
    expect(resolveVersion(SHA, tags)).toBe('4.1.10');
    expect(resolveVersion('v4', tags)).toBe('4.1.10');
    expect(resolveVersion('v2.0.1', [])).toBe('2.0.1');
    expect(resolveVersion('main', tags)).toBeUndefined();
    expect(resolveVersion('c'.repeat(40), tags)).toBeUndefined();
    expect(resolveVersion('v4', [{ name: 'v4', sha: SHA }])).toBeUndefined();
  });
});

describe('compositeActionUses', () => {
  it('lists the actions a composite action uses', () => {
    const content = [
      'runs:',
      '  using: composite',
      '  steps:',
      '    - uses: actions/setup-node@v4',
      '    - run: echo hi',
      '      shell: bash',
      '    - null',
    ].join('\n');
    expect(compositeActionUses(content)).toEqual(['actions/setup-node@v4']);
  });

  it.each([
    ['runs:\n  using: node20\n  main: index.js'],
    ['runs:\n  using: composite'],
    ['[: not yaml'],
    ['null'],
  ])('finds none in %p', (content) => {
    expect(compositeActionUses(content)).toEqual([]);
  });
});
