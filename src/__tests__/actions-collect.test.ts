import { fetchActionsPolicy } from '../services/actions/actions-policy-fetcher.js';
import { readActionsSettings } from '../services/actions/actions-settings.js';
import {
  ACTIONS_CONTROL_ID,
  collectActionsData,
  describeActionsCollection,
  MAX_LOCAL_FILES_PER_REPOSITORY,
  MAX_WORKFLOWS_PER_REPOSITORY,
} from '../services/actions/collect.js';
import type { ActionsSupplyChainSnapshot, Repository } from '../types/index.js';
import { fakeOctokit, fileContent, httpError } from './helpers/fake-octokit.js';

const PERMISSIONS = 'GET /orgs/{org}/actions/permissions';
const SELECTED = 'GET /orgs/{org}/actions/permissions/selected-actions';
const CONTENTS = 'GET /repos/{owner}/{repo}/contents/{path}';

const repo = (name: string, overrides: Partial<Repository> = {}): Repository => ({
  name,
  full_name: `acme/${name}`,
  private: true,
  actions_enabled: true,
  security_enabled: false,
  default_branch: 'main',
  ...overrides,
});

describe('readActionsSettings', () => {
  it('applies defaults and clamps the depth', () => {
    expect(ACTIONS_CONTROL_ID).toBe('HH-GH-024');
    expect(readActionsSettings({})).toEqual({
      requireRestrictedActions: true,
      requireShaPinningPolicy: true,
      forbidVerifiedCreators: false,
      scanRepositoryWorkflows: true,
      maxDepth: 3,
    });
    expect(
      readActionsSettings({
        require_restricted_actions: false,
        require_sha_pinning_policy: false,
        forbid_verified_creators_wildcard: true,
        scan_repository_workflows: false,
        max_depth: 50,
      })
    ).toEqual({
      requireRestrictedActions: false,
      requireShaPinningPolicy: false,
      forbidVerifiedCreators: true,
      scanRepositoryWorkflows: false,
      maxDepth: 5,
    });
    expect(readActionsSettings({ max_depth: 0 }).maxDepth).toBe(1);
    expect(readActionsSettings({ max_depth: 2.5 }).maxDepth).toBe(3);
  });
});

describe('fetchActionsPolicy', () => {
  it('reads the policy and, for selected actions, what is selected', async () => {
    const { octokit } = fakeOctokit({
      [PERMISSIONS]: () => ({
        enabled_repositories: 'all',
        allowed_actions: 'selected',
        sha_pinning_required: true,
      }),
      [SELECTED]: () => ({
        github_owned_allowed: true,
        verified_allowed: false,
        patterns_allowed: ['acme/*', 3],
      }),
    });
    expect(await fetchActionsPolicy(octokit, 'acme')).toEqual({
      enabledRepositories: 'all',
      allowedActions: 'selected',
      shaPinningRequired: true,
      selectedActions: {
        githubOwnedAllowed: true,
        verifiedAllowed: false,
        patternsAllowed: ['acme/*'],
      },
    });
  });

  it('leaves the pinning setting undefined when GitHub does not return it', async () => {
    const { octokit, calls } = fakeOctokit({
      [PERMISSIONS]: () => ({ enabled_repositories: 'all', allowed_actions: 'all' }),
    });
    const policy = await fetchActionsPolicy(octokit, 'acme');
    expect(policy.shaPinningRequired).toBeUndefined();
    expect(policy.selectedActions).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it('records failures with the HTTP status only', async () => {
    const denied = fakeOctokit({
      [PERMISSIONS]: () => {
        throw httpError(403);
      },
    });
    expect(await fetchActionsPolicy(denied.octokit, 'acme')).toEqual({
      unavailable: 'organisation Actions policy: HTTP 403',
    });

    const partial = fakeOctokit({
      [PERMISSIONS]: () => ({ allowed_actions: 'selected', sha_pinning_required: false }),
      [SELECTED]: () => ({}),
    });
    expect((await fetchActionsPolicy(partial.octokit, 'acme')).selectedActions).toEqual({
      githubOwnedAllowed: undefined,
      verifiedAllowed: undefined,
      patternsAllowed: [],
    });

    const selectedDenied = fakeOctokit({
      [PERMISSIONS]: () => ({ allowed_actions: 'selected' }),
      [SELECTED]: () => {
        throw httpError(500);
      },
    });
    expect((await fetchActionsPolicy(selectedDenied.octokit, 'acme')).unavailable).toBe(
      'selected actions: HTTP 500'
    );
  });
});

describe('collectActionsData', () => {
  const workflow = 'on: push\njobs:\n  a:\n    steps:\n      - uses: actions/checkout@v4\n';

  it('scans <org>/.github and active repositories, skipping archived ones and those without Actions', async () => {
    const { octokit, calls } = fakeOctokit({
      [PERMISSIONS]: () => ({ allowed_actions: 'all', sha_pinning_required: true }),
      [CONTENTS]: ({ repo: name, path }) => {
        if (path === '.github/workflows') {
          if (name === 'broken') throw httpError(500);
          if (name === 'empty') throw httpError(404);
          return [
            { path: '.github/workflows/ci.yml', type: 'file' },
            { path: '.github/workflows/notes.md', type: 'file' },
            { path: '.github/workflows/sub', type: 'dir' },
            { path: '.github/workflows/dir.yml', type: 'file' },
          ];
        }
        if (path === '.github/workflows/dir.yml') return [];
        if (name === 'api') throw httpError(403);
        return fileContent(workflow);
      },
      'GET /repos/{owner}/{repo}': () => ({ default_branch: 'main' }),
      'GET /repos/{owner}/{repo}/tags': () => [{ name: 'v4.2.2', commit: { sha: 'a'.repeat(40) } }],
      'GET /advisories': () => [],
    });

    const snapshot = await collectActionsData(
      octokit,
      'acme',
      [
        repo('web'),
        repo('api'),
        repo('broken'),
        repo('empty'),
        repo('old', { archived: true }),
        repo('off', { actions_enabled: false }),
        repo('.github', { default_branch: 'trunk' }),
      ],
      {}
    );

    const listed = calls
      .filter((c) => c.route === CONTENTS && c.params.path === '.github/workflows')
      .map((c) => [c.params.repo, c.params.ref]);
    expect(listed).toEqual([
      ['.github', 'trunk'],
      ['web', 'main'],
      ['api', 'main'],
      ['broken', 'main'],
      ['empty', 'main'],
    ]);
    expect(snapshot.workflowsScanned).toBe(2);
    expect(snapshot.repositoriesNotScanned).toEqual([
      'acme/api: .github/workflows/ci.yml: HTTP 403',
      'acme/broken: .github/workflows: HTTP 500',
    ]);
    expect(snapshot.actions).toEqual([
      expect.objectContaining({
        action: 'actions/checkout',
        ref: 'v4',
        usedIn: [
          { repository: 'acme/.github', workflow: '.github/workflows/ci.yml' },
          { repository: 'acme/web', workflow: '.github/workflows/ci.yml' },
        ],
      }),
    ]);
  });

  it('scans only <org>/.github when repository scanning is off, at most the file limit', async () => {
    const files = Array.from({ length: MAX_WORKFLOWS_PER_REPOSITORY + 3 }, (_, i) => ({
      path: `.github/workflows/w${i}.yml`,
      type: 'file',
    }));
    const { octokit, calls } = fakeOctokit({
      [PERMISSIONS]: () => ({ allowed_actions: 'local_only' }),
      [CONTENTS]: ({ path }) =>
        path === '.github/workflows' ? files : { type: 'dir', content: undefined },
    });
    const snapshot = await collectActionsData(octokit, 'acme', [repo('web')], {
      scan_repository_workflows: false,
    });
    expect(calls.filter((c) => c.route === CONTENTS)).toHaveLength(
      MAX_WORKFLOWS_PER_REPOSITORY + 1
    );
    expect(calls.some((c) => c.params.repo === 'web')).toBe(false);
    expect(snapshot.workflowsScanned).toBe(0);
  });
});

describe('collectActionsData gaps and local actions', () => {
  const policy = {
    [PERMISSIONS]: () => ({ allowed_actions: 'selected', sha_pinning_required: true }),
  };
  const actionRoutes = {
    'GET /repos/{owner}/{repo}': () => ({ default_branch: 'main' }),
    'GET /repos/{owner}/{repo}/tags': () => [],
    'GET /advisories': () => [],
  };

  it('follows local actions and reusable workflows to the remote actions inside them', async () => {
    const files: Record<string, string> = {
      '.github/workflows/ci.yml':
        'on: push\njobs:\n  a:\n    steps:\n      - uses: ./.github/actions/setup\n      - uses: ../escape\n  b:\n    uses: ./.github/workflows/build.yml\n',
      '.github/actions/setup/action.yaml':
        'runs:\n  using: composite\n  steps:\n    - uses: evil/hidden@v1.0.0\n    - uses: ./.github/actions/setup\n',
      '.github/workflows/build.yml':
        'on: workflow_call\njobs:\n  a:\n    steps:\n      - uses: actions/checkout@v4.2.2\n',
    };
    const { octokit } = fakeOctokit({
      ...policy,
      ...actionRoutes,
      [CONTENTS]: ({ repo: name, path }) => {
        if (name !== 'api') throw httpError(404);
        if (path === '.github/workflows') {
          return [
            { path: '.github/workflows/ci.yml', type: 'file' },
            { path: '.github/workflows/build.yml', type: 'file' },
          ];
        }
        const text = files[String(path)];
        if (text === undefined) throw httpError(404);
        return fileContent(text);
      },
    });
    const snapshot = await collectActionsData(octokit, 'acme', [repo('api')], {});
    expect(snapshot.workflowsScanned).toBe(2);
    expect(snapshot.repositoriesNotScanned).toEqual([]);
    const hidden = snapshot.actions.find((a) => a.action === 'evil/hidden');
    expect(hidden?.usedIn).toEqual([
      {
        repository: 'acme/api',
        workflow: '.github/workflows/ci.yml',
        via: './.github/actions/setup',
      },
    ]);
    expect(snapshot.actions.find((a) => a.action === 'actions/checkout')?.usedIn).toEqual(
      expect.arrayContaining([
        { repository: 'acme/api', workflow: '.github/workflows/build.yml' },
        {
          repository: 'acme/api',
          workflow: '.github/workflows/ci.yml',
          via: './.github/workflows/build.yml',
        },
      ])
    );
  });

  it('does not follow local actions past the depth limit', async () => {
    const { octokit, calls } = fakeOctokit({
      ...policy,
      [CONTENTS]: ({ repo: name, path }) => {
        if (name !== 'api') throw httpError(404);
        if (path === '.github/workflows')
          return [{ path: '.github/workflows/ci.yml', type: 'file' }];
        return fileContent('on: push\njobs:\n  a:\n    steps:\n      - uses: ./local\n');
      },
    });
    await collectActionsData(octokit, 'acme', [repo('api')], { max_depth: 1 });
    expect(calls.some((c) => String(c.params.path).startsWith('local'))).toBe(false);
  });

  it(`reports more than ${MAX_LOCAL_FILES_PER_REPOSITORY} local actions, and files over the workflow limit`, async () => {
    const locals = Array.from({ length: MAX_LOCAL_FILES_PER_REPOSITORY + 2 }, (_, i) => `./l${i}`);
    const listing = Array.from({ length: MAX_WORKFLOWS_PER_REPOSITORY + 1 }, (_, i) => ({
      path: `.github/workflows/w${i}.yml`,
      type: 'file',
    }));
    const { octokit } = fakeOctokit({
      ...policy,
      [CONTENTS]: ({ repo: name, path }) => {
        if (name !== 'api') throw httpError(404);
        if (path === '.github/workflows') return listing;
        if (String(path).startsWith('.github/workflows/')) {
          return fileContent(
            `on: push\njobs:\n  a:\n    steps:\n${locals.map((u) => `      - uses: ${u}\n`).join('')}`
          );
        }
        return fileContent('runs:\n  using: composite\n  steps: []\n');
      },
    });
    const snapshot = await collectActionsData(octokit, 'acme', [repo('api')], {});
    expect(snapshot.repositoriesNotScanned).toEqual([
      `acme/api: ${MAX_WORKFLOWS_PER_REPOSITORY + 1} workflow files; only the first ${MAX_WORKFLOWS_PER_REPOSITORY} were read; ` +
        `more than ${MAX_LOCAL_FILES_PER_REPOSITORY} local actions; the rest were not read`,
    ]);
  });

  it('reports workflow and local files that are too large or do not parse', async () => {
    const { octokit } = fakeOctokit({
      ...policy,
      [CONTENTS]: ({ repo: name, path }) => {
        if (name !== 'api') throw httpError(404);
        if (path === '.github/workflows') {
          return [
            { path: '.github/workflows/big.yml', type: 'file' },
            { path: '.github/workflows/bad.yml', type: 'file' },
            { path: '.github/workflows/ok.yml', type: 'file' },
          ];
        }
        if (path === '.github/workflows/big.yml')
          return { content: '', encoding: 'none', size: 2e6 };
        if (path === '.github/workflows/bad.yml') return fileContent('jobs: [unclosed');
        if (path === '.github/workflows/ok.yml') {
          return fileContent(
            'on: push\njobs:\n  a:\n    uses: ./.github/workflows/inner.yml\n  b:\n    steps:\n      - uses: ./act\n'
          );
        }
        if (path === '.github/workflows/inner.yml') return fileContent('not: [valid');
        if (path === 'act/action.yml') return fileContent('runs: [unclosed');
        throw httpError(404);
      },
    });
    const snapshot = await collectActionsData(octokit, 'acme', [repo('api')], {});
    expect(snapshot.workflowsScanned).toBe(2);
    expect(snapshot.repositoriesNotScanned).toEqual([
      'acme/api: .github/workflows/big.yml: too large to read; .github/workflows/bad.yml: could not be parsed; ' +
        '.github/workflows/inner.yml: could not be parsed; act/action.yml: could not be parsed',
    ]);
  });
});

describe('describeActionsCollection', () => {
  const base: ActionsSupplyChainSnapshot = {
    org: 'acme',
    policy: { allowedActions: 'selected', shaPinningRequired: true },
    actions: [],
    workflowsScanned: 4,
    actionsNotChecked: 0,
    repositoriesNotScanned: [],
  };

  it('succeeds when everything was read', () => {
    expect(describeActionsCollection(base)).toEqual({
      warning: false,
      message: 'Checked 0 actions in 4 workflows',
    });
  });

  it('names every gap', () => {
    const status = describeActionsCollection({
      ...base,
      policy: { allowedActions: 'all' },
      actions: [
        { action: 'a/b', ref: 'v1', usedIn: [], risks: [], advisories: [], unavailable: 'x' },
      ],
      actionsNotChecked: 2,
      repositoriesNotScanned: ['acme/api: workflows: HTTP 500'],
    });
    expect(status).toEqual({
      warning: true,
      message:
        'Checked 1 actions in 4 workflows; the SHA pinning setting is not available, so it was not assessed; ' +
        '1 repositories could not be fully scanned; 1 actions could not be fully checked; ' +
        '2 actions over the limit were not checked',
    });
    expect(
      describeActionsCollection({ ...base, policy: { unavailable: 'policy: HTTP 403' } }).message
    ).toBe('Checked 0 actions in 4 workflows; policy: HTTP 403');
  });
});
