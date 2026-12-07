import {
  appMissing,
  conventionalType,
  decide,
  type GateInput,
  toOutputLines,
} from '../../scripts/auto-docs-gate.js';

function input(overrides: Partial<GateInput> = {}): GateInput {
  return {
    action: 'opened',
    title: 'feat(stream): add realtime activity stream',
    draft: false,
    labels: [],
    headRepo: 'owner/repo',
    baseRepo: 'owner/repo',
    actor: 'developer',
    botLogin: 'hubhelper-docs[bot]',
    headCommitMessage: 'feat(stream): add realtime activity stream',
    appClientId: 'Iv23liExample',
    ...overrides,
  };
}

describe('conventionalType', () => {
  it.each([
    ['feat: add x', 'feat'],
    ['fix(auth): handle expiry', 'fix'],
    ['feat(api)!: remove endpoint', 'feat'],
    ['  docs: tidy  ', 'docs'],
  ])('reads the type of %p', (title, type) => {
    expect(conventionalType(title)).toBe(type);
  });

  it.each(['Add a feature', 'feat:no space', 'Feat: capitalised', ''])(
    'returns undefined for %p',
    (title) => {
      expect(conventionalType(title)).toBeUndefined();
    }
  );
});

describe('decide', () => {
  it('runs for feat pull requests', () => {
    expect(decide(input())).toEqual({ run: true, reason: 'pull request type is feat' });
  });

  it('runs for fix pull requests', () => {
    expect(decide(input({ title: 'fix(auth): handle expired token' })).run).toBe(true);
  });

  it('runs for breaking feat pull requests', () => {
    expect(decide(input({ title: 'feat(api)!: remove deprecated endpoint' })).run).toBe(true);
  });

  it('skips other types without the generate label', () => {
    const decision = decide(input({ title: 'refactor: split engine' }));
    expect(decision.run).toBe(false);
    expect(decision.reason).toContain('refactor');
  });

  it('skips titles that are not conventional', () => {
    expect(decide(input({ title: 'Add things' })).reason).toContain('not conventional');
  });

  it('runs other types that carry the generate label', () => {
    expect(decide(input({ title: 'refactor: x', labels: ['docs:generate'] })).run).toBe(true);
  });

  it('skips forks', () => {
    expect(decide(input({ headRepo: 'someone/repo' }))).toEqual({
      run: false,
      reason: 'pull request is from a fork',
    });
  });

  it('compares repositories case-insensitively', () => {
    expect(decide(input({ headRepo: 'Owner/Repo' })).run).toBe(true);
  });

  it('skips drafts', () => {
    expect(decide(input({ draft: true })).reason).toBe('pull request is a draft');
  });

  it('skips pull requests labelled docs:skip, even with docs:generate', () => {
    const decision = decide(input({ labels: ['docs:generate', 'Docs:Skip'] }));
    expect(decision).toEqual({ run: false, reason: 'pull request has the docs:skip label' });
  });

  it('skips events caused by the auto-docs App', () => {
    expect(decide(input({ actor: 'hubhelper-docs[bot]' })).run).toBe(false);
    expect(decide(input({ actor: 'HubHelper-Docs' })).run).toBe(false);
  });

  it('ignores the actor check when no bot login is configured', () => {
    expect(decide(input({ actor: 'hubhelper-docs[bot]', botLogin: undefined })).run).toBe(true);
  });

  it('skips when the head commit was pushed by auto-docs', () => {
    const decision = decide(
      input({ headCommitMessage: 'docs(auto): document stream [auto-docs]\n\nbody' })
    );
    expect(decision).toEqual({ run: false, reason: 'head commit was pushed by auto-docs' });
  });

  it('only checks the commit subject for the marker', () => {
    const message = 'feat: add x\n\nMentions [auto-docs] in the body';
    expect(decide(input({ headCommitMessage: message })).run).toBe(true);
  });

  it('runs when docs:generate is added, even after an auto-docs commit', () => {
    const decision = decide(
      input({
        action: 'labeled',
        addedLabel: 'docs:generate',
        labels: ['docs:generate'],
        title: 'chore: x',
        headCommitMessage: 'docs(auto): document x [auto-docs]',
      })
    );
    expect(decision).toEqual({ run: true, reason: 'docs:generate label added' });
  });

  it('skips when some other label is added', () => {
    const decision = decide(input({ action: 'labeled', addedLabel: 'security' }));
    expect(decision).toEqual({ run: false, reason: 'label added is not docs:generate' });
  });
});

describe('appMissing', () => {
  it.each([undefined, '', '  ', 'PLACEHOLDER', 'placeholder-client-id'])(
    'treats %p as not configured',
    (value) => {
      expect(appMissing(value)).toBe(true);
    }
  );

  it('accepts a real client ID', () => {
    expect(appMissing('Iv23liExample')).toBe(false);
  });
});

describe('decide when the App is not configured', () => {
  it('skips every event, before any other check', () => {
    const expected = { run: false, reason: 'auto-docs GitHub App is not configured yet' };
    expect(decide(input({ appClientId: 'PLACEHOLDER_CLIENT_ID' }))).toEqual(expected);
    expect(decide(input({ appClientId: undefined, action: 'workflow_dispatch' }))).toEqual(
      expected
    );
  });
});

describe('decide for manual runs', () => {
  const manual = (overrides: Partial<GateInput> = {}) =>
    input({ action: 'workflow_dispatch', state: 'open', ...overrides });

  it('runs on an open pull request of any type', () => {
    expect(decide(manual({ title: 'chore: tidy' }))).toEqual({ run: true, reason: 'manual run' });
  });

  it('runs on drafts, after an auto-docs commit and despite docs:skip', () => {
    const decision = decide(
      manual({
        draft: true,
        labels: ['docs:skip'],
        headCommitMessage: 'docs(auto): x [auto-docs]',
      })
    );
    expect(decision.run).toBe(true);
  });

  it('skips closed pull requests', () => {
    expect(decide(manual({ state: 'closed' }))).toEqual({
      run: false,
      reason: 'pull request is not open',
    });
  });

  it('still skips forks', () => {
    expect(decide(manual({ headRepo: 'someone/repo' })).reason).toBe('pull request is from a fork');
  });
});

describe('toOutputLines', () => {
  it('formats GITHUB_OUTPUT lines on one line each', () => {
    expect(toOutputLines({ run: false, reason: 'a\nb' })).toBe('should-run=false\nreason=a b\n');
  });
});
