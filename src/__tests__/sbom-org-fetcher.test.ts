import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  fetchSbomOrgSnapshot,
  findSbomWorkflowReference,
} from '../services/sbom/sbom-org-fetcher.js';
import { fakeOctokit, fileContent, httpError, type RouteHandler } from './helpers/fake-octokit.js';

const SHA = 'cf430e030ddbb5b0abf93d22962f4752f3646cd9';
const OPTIONS = {
  workflowPath: '.github/workflows/sbom.yml',
  workflowGenerators: ['dependency-graph/sbom', 'syft '],
};
const TEMPLATE = readFileSync(
  join(process.cwd(), 'templates', 'org-github', '.github', 'workflows', 'sbom.yml'),
  'utf8'
);

function ruleset(overrides: Record<string, unknown> = {}, workflow: Record<string, unknown> = {}) {
  return {
    id: 7,
    name: 'Require SBOM',
    target: 'branch',
    enforcement: 'active',
    bypass_actors: [{ actor_id: 1, actor_type: 'OrganizationAdmin' }],
    rules: [
      { type: 'deletion' },
      {
        type: 'workflows',
        parameters: {
          workflows: [
            { repository_id: 42, path: '.github/workflows/sbom.yml', sha: SHA, ...workflow },
          ],
        },
      },
    ],
    ...overrides,
  };
}

/** A well set-up organisation; tests override single routes. */
function routes(overrides: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    'GET /repos/{owner}/{repo}': () => ({
      id: 42,
      name: '.github',
      full_name: 'acme/.github',
      private: true,
      visibility: 'internal',
      archived: false,
      default_branch: 'main',
    }),
    'GET /orgs/{org}/rulesets': () => [
      { id: 7, target: 'branch' },
      { id: 8, target: 'tag' },
    ],
    'GET /orgs/{org}/rulesets/{ruleset_id}': () => ruleset(),
    'GET /repos/{owner}/{repo}/contents/{path}': () => fileContent(TEMPLATE),
    'GET /repos/{owner}/{repo}/rules/branches/{branch}': () => [
      { type: 'pull_request', ruleset_id: 3, parameters: { required_approving_review_count: 1 } },
      { type: 'non_fast_forward', ruleset_id: 3 },
      { type: 'deletion', ruleset_id: 3 },
    ],
    'GET /repos/{owner}/{repo}/branches/{branch}/protection': () => {
      throw httpError(404);
    },
    'GET /repos/{owner}/{repo}/actions/permissions/access': () => ({
      access_level: 'organization',
    }),
    ...overrides,
  };
}

describe('fetchSbomOrgSnapshot', () => {
  it('records a sound setup with no problems', async () => {
    const { octokit, calls } = fakeOctokit(routes());
    const snapshot = await fetchSbomOrgSnapshot(octokit, 'acme', OPTIONS);

    expect(snapshot).toEqual({
      org: 'acme',
      workflowPath: '.github/workflows/sbom.yml',
      orgRepoId: 42,
      orgRepoVisibility: 'internal',
      rulesets: [
        {
          id: 7,
          name: 'Require SBOM',
          enforcement: 'active',
          pinnedBy: 'sha',
          pin: SHA,
          bypassActors: ['OrganizationAdmin:1'],
        },
      ],
      workflowProblems: [],
      orgRepoProtectionGaps: [],
      accessLevel: 'organization',
    });
    // The tag ruleset is skipped without reading it, and the workflow is read at the pinned SHA.
    expect(calls.filter((c) => c.route === 'GET /orgs/{org}/rulesets/{ruleset_id}')).toHaveLength(
      1
    );
    expect(calls.find((c) => c.route.endsWith('/contents/{path}'))?.params.ref).toBe(SHA);
  });

  it('stops early when <org>/.github does not exist', async () => {
    const { octokit } = fakeOctokit(
      routes({
        'GET /repos/{owner}/{repo}': () => {
          throw httpError(404);
        },
      })
    );
    const snapshot = await fetchSbomOrgSnapshot(octokit, 'acme', OPTIONS);
    expect(snapshot.orgRepoId).toBeUndefined();
    expect(snapshot.workflowProblems).toEqual([
      'acme/.github does not exist, or the token cannot see it',
    ]);
  });

  it('records, rather than throws, unexpected errors reading <org>/.github', async () => {
    const { octokit } = fakeOctokit(
      routes({
        'GET /repos/{owner}/{repo}': () => {
          throw httpError(500);
        },
      })
    );
    const snapshot = await fetchSbomOrgSnapshot(octokit, 'acme', OPTIONS);
    expect(snapshot.orgRepoUnavailable).toBe('acme/.github: HTTP 500');
    expect(snapshot.workflowProblems).toEqual([]);
  });

  it('records unavailable rulesets and checks the default branch instead', async () => {
    const { octokit, calls } = fakeOctokit(
      routes({
        'GET /orgs/{org}/rulesets': () => {
          throw httpError(403);
        },
      })
    );
    const snapshot = await fetchSbomOrgSnapshot(octokit, 'acme', OPTIONS);
    expect(snapshot.rulesetsUnavailable).toBe('organisation rulesets: HTTP 403');
    expect(snapshot.rulesets).toEqual([]);
    expect(calls.find((c) => c.route.endsWith('/contents/{path}'))?.params.ref).toBe('main');
  });

  it('records rulesets pinned by branch and in evaluate mode', async () => {
    const { octokit } = fakeOctokit(
      routes({
        'GET /orgs/{org}/rulesets/{ruleset_id}': () =>
          ruleset(
            { enforcement: 'evaluate', bypass_actors: undefined },
            { sha: undefined, ref: 'refs/heads/main' }
          ),
      })
    );
    const snapshot = await fetchSbomOrgSnapshot(octokit, 'acme', OPTIONS);
    expect(snapshot.rulesets[0]).toMatchObject({
      enforcement: 'evaluate',
      pinnedBy: 'ref',
      pin: 'refs/heads/main',
      bypassActors: [],
    });
  });

  it('treats a ref that looks like a commit SHA as a branch or tag', async () => {
    const { octokit } = fakeOctokit(
      routes({
        'GET /orgs/{org}/rulesets/{ruleset_id}': () =>
          ruleset({}, { sha: undefined, ref: 'b'.repeat(40) }),
      })
    );
    const snapshot = await fetchSbomOrgSnapshot(octokit, 'acme', OPTIONS);
    expect(snapshot.rulesets[0]).toMatchObject({ pinnedBy: 'ref', pin: 'b'.repeat(40) });
  });

  it('keeps the rulesets it could read when one cannot be read', async () => {
    const { octokit } = fakeOctokit(
      routes({
        'GET /orgs/{org}/rulesets': () => [
          { id: 7, target: 'branch' },
          { id: 9, target: 'branch' },
        ],
        'GET /orgs/{org}/rulesets/{ruleset_id}': ({ ruleset_id }) => {
          if (ruleset_id === 9) throw httpError(502);
          return ruleset();
        },
      })
    );
    const snapshot = await fetchSbomOrgSnapshot(octokit, 'acme', OPTIONS);
    expect(snapshot.rulesets.map((r) => r.id)).toEqual([7]);
    expect(snapshot.rulesetsUnavailable).toBe('organisation ruleset 9: HTTP 502');
  });

  it('ignores rulesets that require other workflows', async () => {
    const { octokit } = fakeOctokit(
      routes({
        'GET /orgs/{org}/rulesets/{ruleset_id}': () => ruleset({}, { path: 'other.yml' }),
      })
    );
    expect((await fetchSbomOrgSnapshot(octokit, 'acme', OPTIONS)).rulesets).toEqual([]);
  });

  it.each([
    [
      'missing',
      () => {
        throw httpError(404);
      },
      `.github/workflows/sbom.yml does not exist at ${SHA}`,
    ],
    [
      'unreadable',
      () => {
        throw httpError(403);
      },
      `.github/workflows/sbom.yml at ${SHA}: HTTP 403`,
    ],
    ['a directory', () => [{ name: 'x' }], '.github/workflows/sbom.yml is not a file'],
    [
      'not a workflow',
      () => fileContent('just: text'),
      `.github/workflows/sbom.yml at ${SHA} is not a valid workflow`,
    ],
  ])('reports a workflow that is %s', async (_name, handler, problem) => {
    const { octokit } = fakeOctokit(
      routes({ 'GET /repos/{owner}/{repo}/contents/{path}': handler as RouteHandler })
    );
    expect((await fetchSbomOrgSnapshot(octokit, 'acme', OPTIONS)).workflowProblems).toEqual([
      problem,
    ]);
  });

  it('reports wrong triggers and a missing SBOM step', async () => {
    const { octokit } = fakeOctokit(
      routes({
        'GET /repos/{owner}/{repo}/contents/{path}': () =>
          fileContent('on: push\njobs:\n  a:\n    steps:\n      - run: npm test\n'),
      })
    );
    const { workflowProblems } = await fetchSbomOrgSnapshot(octokit, 'acme', OPTIONS);
    expect(workflowProblems).toHaveLength(2);
    expect(workflowProblems[0]).toContain(
      'has no pull_request, pull_request_target, merge_group trigger'
    );
    expect(workflowProblems[1]).toContain('has no recognised SBOM generation step');
  });

  it('records protection gaps on <org>/.github', async () => {
    const { octokit } = fakeOctokit(
      routes({ 'GET /repos/{owner}/{repo}/rules/branches/{branch}': () => [] })
    );
    expect((await fetchSbomOrgSnapshot(octokit, 'acme', OPTIONS)).orgRepoProtectionGaps).toEqual([
      'not protected',
    ]);
  });

  it('records when protection cannot be read', async () => {
    const { octokit } = fakeOctokit(
      routes({
        'GET /repos/{owner}/{repo}/rules/branches/{branch}': () => {
          throw httpError(403);
        },
      })
    );
    const snapshot = await fetchSbomOrgSnapshot(octokit, 'acme', OPTIONS);
    expect(snapshot.orgRepoProtectionUnavailable).toBe('branch protection: HTTP 403');
  });

  it('skips the access check for a public repository and tolerates an unreadable one', async () => {
    const publicRepo = fakeOctokit(
      routes({
        'GET /repos/{owner}/{repo}': () => ({ id: 42, private: false, default_branch: 'main' }),
      })
    );
    const snapshot = await fetchSbomOrgSnapshot(publicRepo.octokit, 'acme', OPTIONS);
    expect(snapshot.orgRepoVisibility).toBe('public');
    expect(snapshot.accessLevel).toBeUndefined();
    expect(publicRepo.calls.some((c) => c.route.endsWith('/access'))).toBe(false);

    const unreadable = fakeOctokit(
      routes({
        'GET /repos/{owner}/{repo}/actions/permissions/access': () => {
          throw httpError(403);
        },
      })
    );
    expect(
      (await fetchSbomOrgSnapshot(unreadable.octokit, 'acme', OPTIONS)).accessLevel
    ).toBeUndefined();
  });
});

describe('findSbomWorkflowReference', () => {
  it('matches on repository ID and path only', () => {
    const rules = ruleset().rules;
    expect(findSbomWorkflowReference(rules, 42, '.github/workflows/sbom.yml')?.sha).toBe(SHA);
    expect(findSbomWorkflowReference(rules, 43, '.github/workflows/sbom.yml')).toBeUndefined();
    expect(findSbomWorkflowReference(undefined, 42, '.github/workflows/sbom.yml')).toBeUndefined();
  });
});
