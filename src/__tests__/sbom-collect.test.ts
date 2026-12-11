import { collectSbomData, SBOM_CONTROL_ID } from '../services/sbom/collect.js';
import { readSbomSettings } from '../services/sbom/sbom-settings.js';
import type { Repository } from '../types/index.js';
import { fakeOctokit, fileContent, httpError } from './helpers/fake-octokit.js';

const repo = (name: string, overrides: Partial<Repository> = {}): Repository => ({
  name,
  full_name: `acme/${name}`,
  private: true,
  actions_enabled: true,
  security_enabled: false,
  default_branch: 'main',
  ...overrides,
});

describe('readSbomSettings', () => {
  it('fills in defaults for missing parameters', () => {
    expect(readSbomSettings({})).toEqual({
      sources: [],
      orgWorkflowPath: '.github/workflows/sbom.yml',
      requireShaPinnedRuleset: true,
      acceptedFormats: [],
      filePatterns: [],
      workflowGenerators: [],
      skipWithoutDependencies: true,
      skipForks: true,
    });
  });

  it('keeps only recognised sources and formats, and string list items', () => {
    const settings = readSbomSettings({
      detection_sources: ['committed', 'magic', 3],
      accepted_formats: ['spdx', 'pdf'],
      file_patterns: ['**/bom.json', null],
      org_workflow_path: 'sbom.yml',
      require_sha_pinned_ruleset: false,
      skip_without_dependencies: false,
      skip_forks: false,
    });
    expect(settings).toMatchObject({
      sources: ['committed'],
      acceptedFormats: ['spdx'],
      filePatterns: ['**/bom.json'],
      orgWorkflowPath: 'sbom.yml',
      requireShaPinnedRuleset: false,
      skipWithoutDependencies: false,
      skipForks: false,
    });
  });
});

describe('collectSbomData', () => {
  it('names the control it collects for', () => {
    expect(SBOM_CONTROL_ID).toBe('HH-GH-022');
  });

  it('collects the organisation snapshot and evidence for active repositories only', async () => {
    const { octokit, calls } = fakeOctokit({
      'GET /repos/{owner}/{repo}': () => ({ id: 42, private: false, default_branch: 'main' }),
      'GET /orgs/{org}/rulesets': () => [],
      'GET /repos/{owner}/{repo}/contents/{path}': () => {
        throw httpError(404);
      },
      'GET /repos/{owner}/{repo}/rules/branches/{branch}': ({ repo: name }) =>
        name === 'api'
          ? [
              {
                type: 'workflows',
                ruleset_source_type: 'Organization',
                ruleset_id: 5,
                parameters: {
                  workflows: [{ repository_id: 42, path: '.github/workflows/sbom.yml' }],
                },
              },
            ]
          : [],
    });

    const repositories = [
      repo('api'),
      repo('old', { archived: true }),
      repo('copy', { fork: true }),
    ];
    const result = await collectSbomData(octokit, 'acme', repositories, {
      detection_sources: ['org-ruleset'],
      accepted_formats: ['spdx'],
      skip_without_dependencies: false,
    });

    expect(result.sbomOrg).toMatchObject({ org: 'acme', orgRepoId: 42, rulesets: [] });
    expect(result.repositories[0].sbom?.evidence).toEqual([
      {
        source: 'org-ruleset',
        location: '.github/workflows/sbom.yml',
        format: 'unknown',
        rulesetId: 5,
      },
    ]);
    expect(result.repositories[1].sbom).toBeUndefined();
    expect(result.repositories[2].sbom).toBeUndefined();
    // The input is not changed.
    expect(repositories[0].sbom).toBeUndefined();
    const repoRuleCalls = calls.filter(
      (c) => c.route === 'GET /repos/{owner}/{repo}/rules/branches/{branch}'
    );
    expect(repoRuleCalls.map((c) => c.params.repo)).toEqual(['.github', 'api']);
  });

  it('skips the organisation snapshot when the ruleset is not a source, and collects forks when asked', async () => {
    const { octokit, calls } = fakeOctokit({
      'GET /repos/{owner}/{repo}/git/trees/{tree_sha}': () => ({
        tree: [{ path: 'a.spdx.json', type: 'blob' }],
      }),
      'GET /repos/{owner}/{repo}/contents/{path}': () => fileContent('SPDXVersion: SPDX-2.3'),
    });
    const result = await collectSbomData(octokit, 'acme', [repo('copy', { fork: true })], {
      detection_sources: ['committed'],
      accepted_formats: ['spdx'],
      file_patterns: ['**/*.spdx.json'],
      skip_forks: false,
    });
    expect(result.sbomOrg).toBeUndefined();
    expect(result.repositories[0].sbom?.evidence).toHaveLength(1);
    expect(calls.some((c) => c.route.startsWith('GET /orgs/'))).toBe(false);
  });

  it('does not use the organisation ruleset source when <org>/.github is missing', async () => {
    const { octokit, calls } = fakeOctokit({});
    const result = await collectSbomData(octokit, 'acme', [repo('api')], {
      detection_sources: ['org-ruleset'],
      skip_without_dependencies: false,
    });
    expect(result.sbomOrg?.orgRepoId).toBeUndefined();
    expect(result.repositories[0].sbom).toEqual({ evidence: [] });
    expect(calls.map((c) => c.route)).toEqual(['GET /repos/{owner}/{repo}']);
  });
});
