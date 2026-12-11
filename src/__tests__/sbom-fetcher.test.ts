import {
  fetchSbomSnapshot,
  MAX_CONTENT_SNIFFS,
  MAX_WORKFLOW_FILES,
  type SbomRepoOptions,
} from '../services/sbom/sbom-fetcher.js';
import type { Repository } from '../types/index.js';
import { fakeOctokit, fileContent, httpError, type RouteHandler } from './helpers/fake-octokit.js';

const REPO: Repository = {
  name: 'api',
  full_name: 'acme/api',
  private: true,
  actions_enabled: true,
  security_enabled: false,
  default_branch: 'main',
};

const OPTIONS: SbomRepoOptions = {
  sources: ['org-ruleset', 'committed', 'release-asset', 'workflow'],
  acceptedFormats: ['spdx', 'cyclonedx'],
  filePatterns: ['**/*.spdx.json', '**/bom.json', '**/sbom.json'],
  workflowGenerators: ['syft '],
  orgWorkflow: { repositoryId: 42, path: '.github/workflows/sbom.yml' },
  checkDependencies: true,
};

const TREE = 'GET /repos/{owner}/{repo}/git/trees/{tree_sha}';
const RULES = 'GET /repos/{owner}/{repo}/rules/branches/{branch}';
const RELEASE = 'GET /repos/{owner}/{repo}/releases/latest';
const CONTENTS = 'GET /repos/{owner}/{repo}/contents/{path}';
const DEPS = 'GET /repos/{owner}/{repo}/dependency-graph/sbom';

const tree = (...paths: string[]) => ({
  truncated: false,
  tree: paths.map((path) => ({ path, type: 'blob' })),
});
const withDependencies = () => ({
  sbom: {
    documentDescribes: ['SPDXRef-repo'],
    packages: [{ SPDXID: 'SPDXRef-repo' }, { SPDXID: 'SPDXRef-npm-lodash' }],
  },
});

function run(routes: Record<string, RouteHandler>, options: Partial<SbomRepoOptions> = {}) {
  const fake = fakeOctokit(routes);
  return { fake, result: fetchSbomSnapshot(fake.octokit, REPO, { ...OPTIONS, ...options }) };
}

describe('fetchSbomSnapshot', () => {
  it('stops at the organisation ruleset when it requires the SBOM workflow', async () => {
    const { fake, result } = run({
      [RULES]: () => [
        { type: 'deletion' },
        {
          type: 'workflows',
          ruleset_source_type: 'Organization',
          ruleset_id: 7,
          parameters: { workflows: [{ repository_id: 42, path: '.github/workflows/sbom.yml' }] },
        },
      ],
    });
    expect(await result).toEqual({
      evidence: [
        {
          source: 'org-ruleset',
          location: '.github/workflows/sbom.yml',
          format: 'unknown',
          rulesetId: 7,
        },
      ],
    });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].params).toMatchObject({ owner: 'acme', repo: 'api', branch: 'main' });
  });

  it('does not count a repository ruleset that requires the organisation workflow', async () => {
    const { result } = run(
      {
        [RULES]: () => [
          {
            type: 'workflows',
            ruleset_source_type: 'Repository',
            ruleset_id: 3,
            parameters: { workflows: [{ repository_id: 42, path: '.github/workflows/sbom.yml' }] },
          },
        ],
        [DEPS]: withDependencies,
      },
      { sources: ['org-ruleset'] }
    );
    expect((await result).evidence).toEqual([]);
  });

  it('does not count a workflows rule for another workflow, and skips the source without an org workflow', async () => {
    const other = run({
      [RULES]: () => [
        {
          type: 'workflows',
          ruleset_source_type: 'Organization',
          parameters: { workflows: [{ repository_id: 42, path: 'other.yml' }] },
        },
      ],
      [TREE]: () => tree('README.md'),
      [DEPS]: withDependencies,
    });
    expect((await other.result).evidence).toEqual([]);

    const noOrg = run(
      { [TREE]: () => tree('README.md'), [DEPS]: withDependencies },
      { orgWorkflow: undefined }
    );
    await noOrg.result;
    expect(noOrg.fake.calls.some((c) => c.route === RULES)).toBe(false);
  });

  it('finds a committed SBOM, reading it at the commit the tree was read at', async () => {
    const { fake, result } = run(
      {
        [TREE]: () => ({ ...tree('src/index.ts', 'docs/app.spdx.json'), sha: 'c'.repeat(40) }),
        [CONTENTS]: () => fileContent('{"spdxVersion": "SPDX-2.3"}'),
      },
      { sources: ['committed'] }
    );
    expect((await result).evidence).toEqual([
      { source: 'committed', location: 'docs/app.spdx.json', format: 'spdx' },
    ]);
    expect(fake.calls.find((c) => c.route === CONTENTS)?.params.ref).toBe('c'.repeat(40));
  });

  it('does not take a file name on trust: empty, blank and mislabelled files do not count', async () => {
    const { result } = run(
      {
        [TREE]: () => ({
          truncated: false,
          tree: [
            { path: 'empty.spdx.json', type: 'blob', size: 0 },
            { path: 'blank.spdx.json', type: 'blob', size: 3 },
            { path: 'fake.spdx.json', type: 'blob', size: 5 },
          ],
        }),
        [CONTENTS]: ({ path }) => fileContent(path === 'blank.spdx.json' ? '  \n' : 'hello'),
        [DEPS]: withDependencies,
      },
      { sources: ['committed'] }
    );
    expect((await result).evidence).toEqual([]);
  });

  it('takes the format of a file too large to read from its name', async () => {
    const { fake, result } = run(
      {
        [TREE]: () => ({
          truncated: false,
          tree: [{ path: 'big.spdx.json', type: 'blob', size: 5_000_000 }],
        }),
      },
      { sources: ['committed'] }
    );
    expect((await result).evidence[0]).toMatchObject({ format: 'spdx' });
    expect(fake.calls.some((c) => c.route === CONTENTS)).toBe(false);
  });

  it('ignores SBOM-like files in test and vendored directories', async () => {
    const { fake, result } = run(
      {
        [TREE]: () => tree('test/fixtures/bom.json', 'node_modules/x/sbom.json'),
        [DEPS]: withDependencies,
      },
      { sources: ['committed'] }
    );
    expect((await result).evidence).toEqual([]);
    expect(fake.calls.some((c) => c.route === CONTENTS)).toBe(false);
  });

  it('reads the content of an ambiguous file to find its format', async () => {
    const { fake, result } = run(
      {
        [TREE]: () => tree('sbom.json'),
        [CONTENTS]: () => fileContent('{"bomFormat": "CycloneDX"}'),
      },
      { sources: ['committed'] }
    );
    expect((await result).evidence).toEqual([
      { source: 'committed', location: 'sbom.json', format: 'cyclonedx' },
    ]);
    expect(fake.calls.find((c) => c.route === CONTENTS)?.params).toMatchObject({
      path: 'sbom.json',
      ref: 'main',
    });
  });

  it('accepts a non-empty file of unknown format only when unknown formats are accepted', async () => {
    const { result } = run(
      { [TREE]: () => tree('sbom.json'), [CONTENTS]: () => fileContent('{"packages": []}') },
      { sources: ['committed'], acceptedFormats: ['unknown'] }
    );
    expect((await result).evidence[0].format).toBe('unknown');
  });

  it(`reads at most ${MAX_CONTENT_SNIFFS} ambiguous files`, async () => {
    const files = Array.from({ length: MAX_CONTENT_SNIFFS + 2 }, (_, i) => `d${i}/sbom.json`);
    const { fake, result } = run(
      {
        [TREE]: () => tree(...files),
        [CONTENTS]: () => fileContent('not an sbom'),
        [DEPS]: withDependencies,
      },
      { sources: ['committed'] }
    );
    expect((await result).evidence).toEqual([]);
    expect(fake.calls.filter((c) => c.route === CONTENTS)).toHaveLength(MAX_CONTENT_SNIFFS);
  });

  it('ignores directories and files in formats that are not accepted', async () => {
    const { result } = run(
      {
        [TREE]: () => ({
          truncated: false,
          tree: [
            { path: 'x.spdx.json', type: 'tree' },
            { path: 'bom.json', type: 'blob' },
          ],
        }),
        [DEPS]: withDependencies,
      },
      { sources: ['committed'], acceptedFormats: ['spdx'] }
    );
    expect((await result).evidence).toEqual([]);
  });

  it('finds an SBOM on the latest release', async () => {
    const { result } = run(
      { [RELEASE]: () => ({ assets: [{ name: 'app.tar.gz' }, { name: 'bom.json' }] }) },
      { sources: ['release-asset'] }
    );
    expect((await result).evidence).toEqual([
      { source: 'release-asset', location: 'bom.json', format: 'cyclonedx' },
    ]);
  });

  it('skips release assets in formats that are not accepted', async () => {
    const { result } = run(
      { [RELEASE]: () => ({ assets: [{ name: 'sbom.json' }, {}] }), [DEPS]: withDependencies },
      { sources: ['release-asset'] }
    );
    expect((await result).evidence).toEqual([]);
  });

  it('does not count a workflow that only runs by hand, never runs, or names a generator in a comment', async () => {
    const workflows: Record<string, string> = {
      '.github/workflows/manual.yml':
        'on: workflow_dispatch\njobs:\n  a:\n    steps:\n      - run: syft . -o spdx-json\n',
      '.github/workflows/off.yml':
        'on: push\njobs:\n  a:\n    if: false\n    steps:\n      - run: syft . -o spdx-json\n',
      '.github/workflows/step-off.yml': `on: push\njobs:\n  a:\n    steps:\n      - if: $\{{ false }}\n        run: 'syft .'\n`,
      '.github/workflows/comment.yml':
        "on: push\njobs:\n  a:\n    steps:\n      - run: 'echo hi # syft later'\n",
    };
    const { result } = run(
      {
        [TREE]: () => tree(...Object.keys(workflows)),
        [CONTENTS]: ({ path }) => fileContent(workflows[String(path)]),
        [DEPS]: withDependencies,
      },
      { sources: ['workflow'] }
    );
    expect((await result).evidence).toEqual([]);
  });

  it('lists the workflow directory itself when the tree is truncated', async () => {
    const { fake, result } = run(
      {
        [TREE]: () => ({ ...tree('README.md'), truncated: true }),
        [CONTENTS]: ({ path }) =>
          path === '.github/workflows'
            ? [
                { path: '.github/workflows/sbom.yml', type: 'file' },
                { path: '.github/workflows/sub', type: 'dir' },
              ]
            : fileContent('on: [pull_request]\njobs:\n  a:\n    steps:\n      - run: syft .\n'),
      },
      { sources: ['workflow'] }
    );
    expect((await result).evidence).toEqual([
      { source: 'workflow', location: '.github/workflows/sbom.yml', format: 'unknown' },
    ]);
    expect(fake.calls.filter((c) => c.route === CONTENTS)).toHaveLength(2);

    const unlisted = run(
      {
        [TREE]: () => ({ ...tree('README.md'), truncated: true }),
        [CONTENTS]: () => {
          throw httpError(404);
        },
        [DEPS]: withDependencies,
      },
      { sources: ['workflow'] }
    );
    expect((await unlisted.result).evidence).toEqual([]);
  });

  it('finds a repository workflow that generates an SBOM', async () => {
    const { result } = run(
      {
        [TREE]: () => tree('.github/workflows/ci.yml', '.github/workflows/sbom.yaml'),
        [CONTENTS]: ({ path }) =>
          fileContent(
            path === '.github/workflows/ci.yml'
              ? 'on: push\njobs:\n  a:\n    steps:\n      - run: npm test\n'
              : 'on: push\njobs:\n  a:\n    steps:\n      - run: syft . -o spdx-json\n'
          ),
      },
      { sources: ['workflow'] }
    );
    expect((await result).evidence).toEqual([
      { source: 'workflow', location: '.github/workflows/sbom.yaml', format: 'unknown' },
    ]);
  });

  it(`reads at most ${MAX_WORKFLOW_FILES} workflow files`, async () => {
    const files = Array.from(
      { length: MAX_WORKFLOW_FILES + 5 },
      (_, i) => `.github/workflows/w${i}.yml`
    );
    const { fake, result } = run(
      {
        [TREE]: () => tree(...files),
        [CONTENTS]: () => fileContent('not: a workflow'),
        [DEPS]: withDependencies,
      },
      { sources: ['workflow'] }
    );
    await result;
    expect(fake.calls.filter((c) => c.route === CONTENTS)).toHaveLength(MAX_WORKFLOW_FILES);
  });

  it('reads the tree once for both committed files and workflows', async () => {
    const { fake, result } = run(
      { [TREE]: () => tree('README.md'), [DEPS]: withDependencies },
      { sources: ['committed', 'workflow'] }
    );
    await result;
    expect(fake.calls.filter((c) => c.route === TREE)).toHaveLength(1);
  });

  it('reports dependencies when nothing is found', async () => {
    const found = run(
      { [TREE]: () => tree('README.md'), [DEPS]: withDependencies },
      { sources: ['committed'] }
    );
    expect(await found.result).toEqual({ evidence: [], hasDependencies: true });

    const none = run(
      {
        [TREE]: () => tree('README.md'),
        [DEPS]: () => ({
          sbom: { documentDescribes: ['SPDXRef-repo'], packages: [{ SPDXID: 'SPDXRef-repo' }] },
        }),
      },
      { sources: ['committed'] }
    );
    expect((await none.result).hasDependencies).toBe(false);

    const unreadable = run(
      {
        [TREE]: () => tree('README.md'),
        [DEPS]: () => {
          throw httpError(404);
        },
      },
      { sources: ['committed'] }
    );
    expect((await unreadable.result).hasDependencies).toBeUndefined();

    const notChecked = run(
      { [TREE]: () => tree('README.md') },
      { sources: ['committed'], checkDependencies: false }
    );
    expect(await notChecked.result).toEqual({ evidence: [] });
  });

  it('treats an empty repository as having nothing to inventory', async () => {
    const { result } = run(
      {
        [TREE]: () => {
          throw httpError(409);
        },
      },
      { sources: ['committed', 'workflow'] }
    );
    expect(await result).toEqual({ evidence: [], hasDependencies: false });
  });

  it('marks collection incomplete when a request fails or the tree is truncated', async () => {
    const failed = run({
      [RULES]: () => {
        throw httpError(403);
      },
      [TREE]: () => {
        throw httpError(500);
      },
      [RELEASE]: () => {
        throw httpError(404);
      },
      [DEPS]: withDependencies,
    });
    expect((await failed.result).incomplete).toBe(
      'branch rules: HTTP 403; repository tree: HTTP 500'
    );

    const truncated = run(
      { [TREE]: () => ({ ...tree('README.md'), truncated: true }), [DEPS]: withDependencies },
      { sources: ['committed'] }
    );
    expect((await truncated.result).incomplete).toBe('repository tree too large to list in full');

    const unreadableFile = run(
      {
        [TREE]: () => tree('sbom.json'),
        [CONTENTS]: () => {
          throw httpError(403);
        },
        [DEPS]: withDependencies,
      },
      { sources: ['committed'] }
    );
    expect((await unreadableFile.result).incomplete).toBe('sbom.json: HTTP 403');
  });

  it('does not mark found evidence incomplete', async () => {
    const { result } = run({
      [RULES]: () => {
        throw httpError(403);
      },
      [TREE]: () => tree('app.spdx.json'),
      [CONTENTS]: () => fileContent('SPDXVersion: SPDX-2.3'),
    });
    expect(await result).toEqual({
      evidence: [{ source: 'committed', location: 'app.spdx.json', format: 'spdx' }],
    });
  });

  it('uses HEAD when the default branch is unknown and passes on unexpected errors', async () => {
    const fake = fakeOctokit({ [TREE]: () => tree('a.spdx.json') });
    await fetchSbomSnapshot(
      fake.octokit,
      { ...REPO, default_branch: undefined },
      { ...OPTIONS, sources: ['committed'] }
    );
    expect(fake.calls[0].params.tree_sha).toBe('HEAD');

    const broken = fakeOctokit({ [TREE]: () => ({ tree: null }) });
    expect(
      await fetchSbomSnapshot(broken.octokit, REPO, {
        ...OPTIONS,
        sources: ['committed'],
        checkDependencies: false,
      })
    ).toEqual({ evidence: [] });
  });
});
