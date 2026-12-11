import {
  checkActionsInUse,
  MAX_TAG_PAGES,
  type WorkflowSource,
} from '../services/actions/actions-supply-chain-fetcher.js';
import { fakeOctokit, fileContent, httpError, type RouteHandler } from './helpers/fake-octokit.js';

const REPO = 'GET /repos/{owner}/{repo}';
const TAGS = 'GET /repos/{owner}/{repo}/tags';
const COMPARE = 'GET /repos/{owner}/{repo}/compare/{basehead}';
const ADVISORIES = 'GET /advisories';
const CONTENTS = 'GET /repos/{owner}/{repo}/contents/{path}';

const SHA = 'a'.repeat(40);
const FORK_SHA = 'f'.repeat(40);

const workflow = (...uses: string[]) =>
  `on: push\njobs:\n  a:\n    steps:\n${uses.map((u) => `      - uses: ${u}\n`).join('')}`;

const source = (content: string, repository = 'acme/api'): WorkflowSource => ({
  repository,
  workflow: '.github/workflows/ci.yml',
  content,
});

/** A healthy action repository; tests override single routes. */
function routes(overrides: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    [REPO]: () => ({ default_branch: 'main', archived: false }),
    [TAGS]: () => [
      { name: 'v4', commit: { sha: SHA } },
      { name: 'v4.2.2', commit: { sha: SHA } },
    ],
    [COMPARE]: () => ({ status: 'behind' }),
    [ADVISORIES]: () => [],
    ...overrides,
  };
}

const check = (r: Record<string, RouteHandler>, sources: WorkflowSource[], maxDepth = 3) => {
  const fake = fakeOctokit(r);
  return { fake, result: checkActionsInUse(fake.octokit, sources, { maxDepth }) };
};

describe('checkActionsInUse', () => {
  it('passes a maintained action pinned to a release commit with no advisories', async () => {
    const { fake, result } = check(routes(), [source(workflow(`actions/checkout@${SHA}`))]);
    expect(await result).toEqual({
      actions: [
        {
          action: 'actions/checkout',
          ref: SHA,
          version: '4.2.2',
          usedIn: [{ repository: 'acme/api', workflow: '.github/workflows/ci.yml' }],
          risks: [],
          advisories: [],
        },
      ],
      actionsNotChecked: 0,
    });
    // The tag matched, so no comparison was needed.
    expect(fake.calls.some((c) => c.route === COMPARE)).toBe(false);
    expect(fake.calls.find((c) => c.route === ADVISORIES)?.params).toMatchObject({
      ecosystem: 'actions',
      affects: 'actions/checkout@4.2.2',
    });
  });

  it('reports advisories for the version in use, leaving out withdrawn ones', async () => {
    const { result } = check(
      routes({
        [ADVISORIES]: () => [
          {
            ghsa_id: 'GHSA-xxxx',
            severity: 'high',
            summary: 'Leaks secrets',
            html_url: 'https://github.com/advisories/GHSA-xxxx',
          },
          { ghsa_id: 'GHSA-old', withdrawn_at: '2024-01-01T00:00:00Z' },
          {},
        ],
      }),
      [source(workflow('actions/checkout@v4'))]
    );
    const [usage] = (await result).actions;
    expect(usage.version).toBe('4.2.2');
    expect(usage.risks).toEqual(['vulnerable']);
    expect(usage.advisories).toEqual([
      {
        ghsaId: 'GHSA-xxxx',
        severity: 'high',
        summary: 'Leaks secrets',
        url: 'https://github.com/advisories/GHSA-xxxx',
      },
      { ghsaId: 'unknown', severity: undefined, summary: undefined, url: undefined },
    ]);
  });

  it('says when advisories exist but the version is unknown, and queries the action path too', async () => {
    const { fake, result } = check(routes({ [ADVISORIES]: () => [{ ghsa_id: 'GHSA-1' }] }), [
      source(workflow('acme/tools/lint@main')),
    ]);
    expect((await result).actions[0].risks).toEqual(['advisory-version-unknown']);
    expect(fake.calls.find((c) => c.route === ADVISORIES)?.params.affects).toBe(
      'acme/tools,acme/tools/lint'
    );
  });

  it.each([
    ['ahead', true],
    ['diverged', true],
    ['identical', false],
    ['behind', false],
  ])(
    'treats a SHA whose comparison is %p as from another repository: %p',
    async (status, risky) => {
      const { fake, result } = check(routes({ [COMPARE]: () => ({ status }) }), [
        source(workflow(`actions/checkout@${FORK_SHA}`)),
      ]);
      expect((await result).actions[0].risks.includes('unreachable-sha')).toBe(risky);
      expect(fake.calls.find((c) => c.route === COMPARE)?.params.basehead).toBe(
        `main...${FORK_SHA}`
      );
    }
  );

  it('treats a SHA the repository does not know as unreachable, and records other failures', async () => {
    const unknown = check(
      routes({
        [COMPARE]: () => {
          throw httpError(404);
        },
      }),
      [source(workflow(`actions/checkout@${FORK_SHA}`))]
    );
    expect((await unknown.result).actions[0].risks).toEqual(['unreachable-sha']);

    const failed = check(
      routes({
        [COMPARE]: () => {
          throw httpError(500);
        },
      }),
      [source(workflow(`actions/checkout@${FORK_SHA}`))]
    );
    const [usage] = (await failed.result).actions;
    expect(usage.risks).toEqual([]);
    expect(usage.unavailable).toBe('commit comparison: HTTP 500');

    const noBranch = check(routes({ [REPO]: () => ({}) }), [
      source(workflow(`actions/checkout@${FORK_SHA}`)),
    ]);
    expect((await noBranch.result).actions[0].risks).toEqual([]);
  });

  it('reports archived and disabled action repositories', async () => {
    const { result } = check(
      routes({
        [REPO]: ({ repo }) =>
          repo === 'old' ? { archived: true, default_branch: 'main' } : { disabled: true },
      }),
      [source(workflow('acme/old@v1.0.0', 'acme/gone@v1.0.0'))]
    );
    expect((await result).actions.map((a) => a.risks)).toEqual([
      ['unmaintained'],
      ['unmaintained'],
    ]);
  });

  it('records an unreadable action repository or advisory lookup without failing', async () => {
    const { result } = check(
      routes({
        [REPO]: ({ repo }) => {
          if (repo === 'private') throw httpError(404);
          return { default_branch: 'main' };
        },
        [ADVISORIES]: () => {
          throw httpError(403);
        },
      }),
      [source(workflow('acme/private@v1', 'acme/public@v1'))]
    );
    expect((await result).actions.map((a) => a.unavailable)).toEqual([
      'action repository: HTTP 404',
      'advisories: HTTP 403',
    ]);
  });

  it(`reads at most ${MAX_TAG_PAGES} pages of tags, stopping early on a short page or an error`, async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({
      name: `t${i}`,
      commit: { sha: 'c'.repeat(40) },
    }));
    const full = check(routes({ [TAGS]: () => page }), [source(workflow('a/b@v1'))]);
    await full.result;
    expect(full.fake.calls.filter((c) => c.route === TAGS)).toHaveLength(MAX_TAG_PAGES);

    const failing = check(
      routes({
        [TAGS]: ({ page: n }) => {
          if (n === 2) throw httpError(500);
          return page;
        },
      }),
      [source(workflow('a/b@v1'))]
    );
    await failing.result;
    expect(failing.fake.calls.filter((c) => c.route === TAGS)).toHaveLength(2);
  });

  it('looks each action repository up once, however many refs and repositories use it', async () => {
    const { fake, result } = check(routes(), [
      source(workflow('actions/checkout@v4', 'actions/checkout@v4.2.2')),
      source(workflow('actions/checkout@v4'), 'acme/web'),
    ]);
    const { actions } = await result;
    expect(actions).toHaveLength(2);
    expect(actions[0].usedIn.map((u) => u.repository)).toEqual(['acme/api', 'acme/web']);
    expect(fake.calls.filter((c) => c.route === REPO)).toHaveLength(1);
    expect(fake.calls.filter((c) => c.route === TAGS)).toHaveLength(1);
    // Same version: the advisory lookup is shared too.
    expect(fake.calls.filter((c) => c.route === ADVISORIES)).toHaveLength(1);
  });

  it('follows composite actions and reusable workflows, recording what pulls each action in', async () => {
    const { result } = check(
      routes({
        [CONTENTS]: ({ repo, path }) => {
          if (repo === 'composite' && path === 'action.yml') throw httpError(404);
          if (repo === 'composite' && path === 'action.yaml') {
            return fileContent(
              'runs:\n  using: composite\n  steps:\n    - uses: acme/inner@v1.0.0\n'
            );
          }
          if (repo === 'shared' && path === '.github/workflows/build.yml') {
            return fileContent(workflow('acme/inner@v1.0.0', './local'));
          }
          throw httpError(404);
        },
      }),
      [source(workflow('acme/composite@v1.0.0', 'acme/shared/.github/workflows/build.yml@v1.0.0'))]
    );
    const inner = (await result).actions.find((a) => a.action === 'acme/inner');
    expect(inner?.usedIn).toEqual([
      { repository: 'acme/api', workflow: '.github/workflows/ci.yml', via: 'acme/composite' },
      {
        repository: 'acme/api',
        workflow: '.github/workflows/ci.yml',
        via: 'acme/shared/.github/workflows/build.yml',
      },
    ]);
  });

  it('stops at the depth limit and survives cycles', async () => {
    const composite = (next: string) =>
      fileContent(`runs:\n  using: composite\n  steps:\n    - uses: ${next}\n`);
    const r = routes({
      [CONTENTS]: ({ repo }) => {
        if (repo === 'a') return composite('acme/b@v1.0.0');
        if (repo === 'b') return composite('acme/a@v1.0.0');
        throw httpError(404);
      },
    });
    const shallow = check(r, [source(workflow('acme/a@v1.0.0'))], 1);
    expect((await shallow.result).actions.map((a) => a.action)).toEqual(['acme/a']);
    expect(shallow.fake.calls.some((c) => c.route === CONTENTS)).toBe(false);

    const deep = check(r, [source(workflow('acme/a@v1.0.0'))], 5);
    const { actions } = await deep.result;
    expect(actions.map((a) => a.action)).toEqual(['acme/a', 'acme/b']);
    // a uses b, which uses a again: a is used directly and through b.
    expect(actions[0].usedIn).toEqual([
      { repository: 'acme/api', workflow: '.github/workflows/ci.yml' },
      { repository: 'acme/api', workflow: '.github/workflows/ci.yml', via: 'acme/b' },
    ]);
    expect(actions[1].usedIn).toEqual([
      { repository: 'acme/api', workflow: '.github/workflows/ci.yml', via: 'acme/a' },
    ]);
  });

  it('records a failed read of a nested file', async () => {
    const { result } = check(
      routes({
        [CONTENTS]: () => {
          throw httpError(502);
        },
      }),
      [source(workflow('acme/x/.github/workflows/y.yml@v1.0.0'))]
    );
    expect((await result).actions[0].unavailable).toBe('.github/workflows/y.yml: HTTP 502');
  });

  it('counts actions beyond the limit without checking them', async () => {
    const fake = fakeOctokit(routes());
    const result = await checkActionsInUse(
      fake.octokit,
      [source(workflow('a/one@v1', 'a/two@v1', 'a/three@v1', 'a/three@v1'))],
      { maxDepth: 1, maxActions: 1 }
    );
    expect(result.actions.map((a) => a.action)).toEqual(['a/one']);
    expect(result.actionsNotChecked).toBe(2);
  });

  it('resolves a dense graph of composite actions quickly (no walk per path)', async () => {
    const n = 14;
    const names = Array.from({ length: n }, (_, i) => `acme/acts/a${i}@main`);
    const composite = fileContent(
      `runs:\n  using: composite\n  steps:\n${names.map((u) => `    - uses: ${u}\n`).join('')}`
    );
    const started = Date.now();
    const { result } = check(routes({ [CONTENTS]: () => composite }), [source(workflow(...names))]);
    const { actions } = await result;
    expect(Date.now() - started).toBeLessThan(5000);
    expect(actions).toHaveLength(n);
    // Used directly, and through each of the other actions.
    expect(actions[0].usedIn).toHaveLength(n);
  });

  it('takes direct uses from each repository in turn, so one cannot use up the limit', async () => {
    const fake = fakeOctokit(routes());
    const flood = Array.from({ length: 10 }, (_, i) => `me/x@t${i}`);
    const result = await checkActionsInUse(
      fake.octokit,
      [
        source(workflow(...flood), 'acme/attacker'),
        source(workflow('actions/checkout@v4'), 'acme/web'),
      ],
      { maxDepth: 1, maxActions: 3 }
    );
    expect(result.actions.map((a) => `${a.action}@${a.ref}`)).toEqual([
      'me/x@t0',
      'actions/checkout@v4',
      'me/x@t1',
    ]);
    expect(result.actionsNotChecked).toBe(8);
  });

  it('checks every release version on the pinned commit, so an extra tag cannot hide an advisory', async () => {
    const { fake, result } = check(
      routes({
        [TAGS]: () => [
          { name: 'v1.0.0', commit: { sha: SHA } },
          { name: 'v99.0.0', commit: { sha: SHA } },
        ],
      }),
      [source(workflow(`acme/tool@${SHA}`))]
    );
    expect((await result).actions[0].version).toBe('99.0.0');
    expect(fake.calls.find((c) => c.route === ADVISORIES)?.params.affects).toBe(
      'acme/tool@1.0.0,acme/tool@99.0.0'
    );
  });

  it('reports nested files that are too large or do not parse, rather than reading them as empty', async () => {
    const { result } = check(
      routes({
        [CONTENTS]: ({ repo, path }) => {
          if (repo === 'big' && path === 'action.yml') {
            return { content: '', encoding: 'none', size: 5_000_000 };
          }
          if (repo === 'bad' && path === 'action.yml') return fileContent('[: not yaml');
          if (repo === 'flow') return fileContent('not: [a workflow');
          throw httpError(404);
        },
      }),
      [
        source(
          workflow('acme/big@v1.0.0', 'acme/bad@v1.0.0', 'acme/flow/.github/workflows/x.yml@v1.0.0')
        ),
      ]
    );
    expect((await result).actions.map((a) => a.unavailable)).toEqual([
      'action.yml: too large to read',
      'action.yml: could not be parsed',
      '.github/workflows/x.yml: could not be parsed',
    ]);
  });

  it('records uses from local actions with the local action as the route', async () => {
    const { result } = check(routes(), [
      {
        repository: 'acme/api',
        workflow: '.github/workflows/ci.yml',
        content: 'runs:\n  using: composite\n  steps:\n    - uses: actions/checkout@v4\n',
        kind: 'action',
        via: './.github/actions/setup',
      },
    ]);
    expect((await result).actions[0].usedIn).toEqual([
      {
        repository: 'acme/api',
        workflow: '.github/workflows/ci.yml',
        via: './.github/actions/setup',
      },
    ]);
  });

  it('ignores local actions, Docker images and files that are not workflows', async () => {
    const { result } = check(routes(), [
      source(workflow('./local', 'docker://alpine')),
      source('not: [a workflow'),
    ]);
    expect((await result).actions).toEqual([]);
  });
});
