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
          parameters: { workflows: [{ repository_id: 42, path: '.github/workflows/sbom.yml' }] },
        },
      ],
    });
    expect(await result).toEqual({
      evidence: [
        { source: 'org-ruleset', location: '.github/workflows/sbom.yml', format: 'unknown' },
      ],
    });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].params).toMatchObject({ owner: 'acme', repo: 'api', branch: 'main' });
  });

  it('does not count a workflows rule for another workflow, and skips the source without an org workflow', async () => {
    const other = run({
      [RULES]: () => [
        {
          type: 'workflows',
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

  it('finds a committed SBOM named by format', async () => {
    const { result } = run(
      { [TREE]: () => tree('src/index.ts', 'docs/app.spdx.json') },
      { sources: ['committed'] }
    );
    expect((await result).evidence).toEqual([
      { source: 'committed', location: 'docs/app.spdx.json', format: 'spdx' },
    ]);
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

  it('accepts an ambiguous file without reading it when unknown formats are accepted', async () => {
    const { fake, result } = run(
      { [TREE]: () => tree('sbom.json') },
      { sources: ['committed'], acceptedFormats: ['unknown'] }
    );
    expect((await result).evidence[0].format).toBe('unknown');
    expect(fake.calls.some((c) => c.route === CONTENTS)).toBe(false);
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
