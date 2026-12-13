import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { canRunOrgWorkflow, SbomPresenceEvaluator } from '../evaluators/sbom-presence-evaluator.js';
import { ParameterValidationError } from '../policy/errors.js';
import type { EvaluationContext } from '../policy/types.js';
import type {
  Repository,
  SbomOrgSnapshot,
  SbomRuleset,
  SbomSnapshot,
  SecurityIssue,
} from '../types/index.js';

const PARAMS: Record<string, unknown> = (() => {
  const catalog = parseYaml(readFileSync(join(process.cwd(), 'policies', 'catalog.yaml'), 'utf8'));
  const control = catalog.controls.find((c: { id: string }) => c.id === 'HH-GH-023');
  return Object.fromEntries(
    control.parameter.map((p: { id: string; default: unknown }) => [p.id, p.default])
  );
})();

function repo(sbom: SbomSnapshot | undefined, overrides: Partial<Repository> = {}): Repository {
  return {
    name: 'api',
    full_name: 'acme/api',
    private: true,
    visibility: 'private',
    actions_enabled: true,
    security_enabled: false,
    sbom,
    ...overrides,
  };
}

const RULESET: SbomRuleset = {
  id: 7,
  name: 'Require SBOM',
  enforcement: 'active',
  pinnedBy: 'sha',
  pin: 'a'.repeat(40),
  bypassActors: ['OrganizationAdmin:1'],
};

function org(overrides: Partial<SbomOrgSnapshot> = {}): SbomOrgSnapshot {
  return {
    org: 'acme',
    workflowPath: '.github/workflows/sbom.yml',
    orgRepoId: 42,
    orgRepoVisibility: 'private',
    rulesets: [RULESET],
    workflowProblems: [],
    orgRepoProtectionGaps: [],
    accessLevel: 'organization',
    ...overrides,
  };
}

function context(repositories: Repository[], sbomOrg?: SbomOrgSnapshot): EvaluationContext {
  return {
    repositories,
    pullRequests: [],
    workflowRuns: [],
    scope: { 'lookback-days': 30 },
    sbomOrg,
  } as EvaluationContext;
}

const covered: SbomSnapshot = {
  evidence: [
    {
      source: 'org-ruleset',
      location: '.github/workflows/sbom.yml',
      format: 'unknown',
      rulesetId: 7,
    },
  ],
};
const nothing: SbomSnapshot = { evidence: [], hasDependencies: true };

describe('SbomPresenceEvaluator', () => {
  const evaluator = new SbomPresenceEvaluator();
  const evaluate = async (ctx: EvaluationContext, params: Record<string, unknown> = PARAMS) => {
    const result = await evaluator.evaluate(ctx, params, 'medium');
    return { ...result, issues: result.issues as SecurityIssue[] };
  };

  it('is compliant when the ruleset covers every repository and the setup is sound', async () => {
    const result = await evaluate(context([repo(covered)], org()));
    expect(result.issues).toEqual([]);
    expect(result.metadata).toMatchObject({ itemsEvaluated: 1, notAssessed: false });
  });

  it.each([
    ['committed', { source: 'committed', location: 'a.spdx.json', format: 'spdx' }],
    ['release-asset', { source: 'release-asset', location: 'bom.json', format: 'cyclonedx' }],
    ['workflow', { source: 'workflow', location: '.github/workflows/sbom.yml', format: 'unknown' }],
  ] as const)('accepts %s evidence', async (_name, evidence) => {
    const result = await evaluate(context([repo({ evidence: [evidence] })], org()));
    expect(result.issues).toEqual([]);
  });

  it('rejects evidence from sources or formats the profile does not accept', async () => {
    const params = { ...PARAMS, detection_sources: ['org-ruleset'], accepted_formats: ['spdx'] };
    const result = await evaluate(
      context(
        [
          repo({ evidence: [{ source: 'committed', location: 'a.spdx.json', format: 'spdx' }] }),
          repo(
            { evidence: [{ source: 'release-asset', location: 'bom.json', format: 'cyclonedx' }] },
            { full_name: 'acme/web' }
          ),
        ],
        org()
      ),
      params
    );
    expect(result.issues.map((i) => i.repository)).toEqual(['acme/api', 'acme/web']);
    expect(result.issues[0].details.evidence_rejected).toEqual(['committed:a.spdx.json']);

    const formatOnly = await evaluate(
      context([
        repo({
          evidence: [{ source: 'release-asset', location: 'bom.json', format: 'cyclonedx' }],
        }),
      ]),
      { ...PARAMS, detection_sources: ['release-asset'], accepted_formats: ['spdx'] }
    );
    expect(formatOnly.issues).toHaveLength(1);
  });

  it.each([
    ['excluded-by-ruleset', repo(nothing), org()],
    ['actions-disabled', repo(nothing, { actions_enabled: false }), org()],
    ['no-ruleset', repo(nothing), org({ rulesets: [] })],
    ['no-ruleset', repo(nothing), org({ rulesets: [{ ...RULESET, enforcement: 'evaluate' }] })],
    ['workflow-not-visible', repo(covered, { visibility: 'public', private: false }), org()],
  ])('explains a missing SBOM as %s', async (reason, repository, orgSnapshot) => {
    const result = await evaluate(context([repository], orgSnapshot));
    const missing = result.issues.filter((i) => i.type === 'sbom-missing');
    expect(missing).toEqual([
      expect.objectContaining({
        repository: 'acme/api',
        severity: 'medium',
        description: `acme/api has no SBOM (${reason.replace(/-/g, ' ')})`,
        details: expect.objectContaining({ reason }),
      }),
    ]);
  });

  it('gives no-other-evidence when the organisation ruleset is not a source', async () => {
    const result = await evaluate(context([repo(nothing)]), {
      ...PARAMS,
      detection_sources: ['committed'],
    });
    expect(result.issues[0].details.reason).toBe('no-other-evidence');
  });

  it('skips archived repositories, forks, repositories without dependencies and ones never collected', async () => {
    const repositories = [
      repo(nothing, { archived: true }),
      repo(nothing, { fork: true }),
      repo({ evidence: [], hasDependencies: false }),
      repo(undefined),
    ];
    const result = await evaluate(context(repositories));
    expect(result.issues).toEqual([]);
    expect(result.metadata).toMatchObject({ itemsEvaluated: 0, notAssessed: true });
  });

  it('reports repositories it could not finish checking as not assessed, at low severity', async () => {
    const result = await evaluate(
      context([
        repo({ evidence: [], incomplete: 'repository tree: HTTP 500' }),
        repo(
          {
            evidence: [{ source: 'committed', location: 'a.spdx.json', format: 'spdx' }],
            incomplete: 'latest release: HTTP 500',
          },
          { full_name: 'acme/web' }
        ),
      ])
    );
    expect(result.issues).toEqual([
      expect.objectContaining({
        type: 'sbom-not-assessed',
        severity: 'low',
        repository: 'acme/api',
        description: 'acme/api could not be checked for an SBOM (repository tree: HTTP 500)',
      }),
    ]);
    expect(result.metadata).toMatchObject({ itemsEvaluated: 1 });
  });

  it('reports ruleset coverage as not assessed when <org>/.github could not be read', async () => {
    const snapshot = org({ orgRepoId: undefined, rulesets: [], orgRepoUnavailable: 'HTTP 502' });
    const result = await evaluate(context([repo(nothing)], snapshot), {
      ...PARAMS,
      detection_sources: ['org-ruleset'],
    });
    expect(result.issues.map((i) => i.type)).toEqual(['sbom-not-assessed']);
  });

  it('accepts ruleset evidence only from a checked, active organisation ruleset', async () => {
    const fromRuleset = (rulesetId?: number) =>
      repo({
        evidence: [
          {
            source: 'org-ruleset',
            location: '.github/workflows/sbom.yml',
            format: 'unknown',
            rulesetId,
          },
        ],
      });
    const missing = async (snapshot: SbomOrgSnapshot, candidate = fromRuleset(99)) =>
      (await evaluate(context([candidate], snapshot))).issues.filter(
        (i) => i.type === 'sbom-missing'
      ).length;

    // Unknown ruleset, a ruleset in evaluate mode, or no ruleset ID: not evidence.
    expect(await missing(org())).toBe(1);
    expect(
      await missing(org({ rulesets: [{ ...RULESET, enforcement: 'evaluate' }] }), fromRuleset(7))
    ).toBe(1);
    expect(await missing(org(), fromRuleset(undefined))).toBe(1);
    // Rulesets could not all be read: the per-repository organisation rule is accepted.
    expect(await missing(org({ rulesetsUnavailable: 'HTTP 403' }))).toBe(0);
  });

  it('assesses forks and dependency-free repositories when told to', async () => {
    const result = await evaluate(
      context([repo(nothing, { fork: true }), repo({ evidence: [], hasDependencies: false })]),
      {
        ...PARAMS,
        detection_sources: ['committed'],
        skip_forks: false,
        skip_without_dependencies: false,
      }
    );
    expect(result.issues).toHaveLength(2);
  });

  describe('organisation checks', () => {
    const orgIssues = async (snapshot: SbomOrgSnapshot, params = PARAMS) =>
      (await evaluate(context([repo(covered)], snapshot), params)).issues.filter(
        (i) => i.type !== 'sbom-missing'
      );

    it('reports a missing ruleset against the organisation', async () => {
      expect(await orgIssues(org({ rulesets: [] }))).toEqual([
        expect.objectContaining({
          type: 'sbom-ruleset-missing',
          repository: 'acme',
          description:
            'No organisation ruleset in acme requires acme/.github/.github/workflows/sbom.yml',
        }),
      ]);
    });

    it('reports rulesets that are not enforced', async () => {
      const [issue] = await orgIssues(org({ rulesets: [{ ...RULESET, enforcement: 'evaluate' }] }));
      expect(issue.type).toBe('sbom-ruleset-not-enforced');
      expect(issue.description).toContain('(Require SBOM: evaluate)');
      expect(issue.details.rulesets).toEqual([
        expect.objectContaining({ id: 7, bypass_actors: ['OrganizationAdmin:1'] }),
      ]);
    });

    it('reports rulesets pinned to a branch unless allowed', async () => {
      const unpinned = org({ rulesets: [{ ...RULESET, pinnedBy: 'ref', pin: 'main' }] });
      expect((await orgIssues(unpinned)).map((i) => i.type)).toEqual(['sbom-ruleset-unpinned']);
      expect(await orgIssues(unpinned, { ...PARAMS, require_sha_pinned_ruleset: false })).toEqual(
        []
      );
      // A SHA-pinned ruleset does not hide an unpinned one.
      const mixed = org({
        rulesets: [{ ...RULESET, id: 8, name: 'Branch pinned', pinnedBy: 'ref' }, RULESET],
      });
      const issues = await orgIssues(mixed);
      expect(issues.map((i) => i.type)).toEqual(['sbom-ruleset-unpinned']);
      expect(issues[0].description).toMatch(/: Branch pinned$/);
      expect(issues[0].details.rulesets).toEqual([expect.objectContaining({ id: 8 })]);
    });

    it('reports workflow problems, an unprotected repository and blocked access', async () => {
      const issues = await orgIssues(
        org({
          workflowProblems: ['a', 'b'],
          orgRepoProtectionGaps: ['not protected'],
          accessLevel: 'none',
        })
      );
      expect(issues.map((i) => [i.type, i.repository])).toEqual([
        ['sbom-org-workflow-invalid', 'acme/.github'],
        ['sbom-org-repo-unprotected', 'acme/.github'],
        ['sbom-org-workflow-inaccessible', 'acme/.github'],
      ]);
      expect(issues[0].description).toBe('The SBOM workflow in acme/.github: a; b');
    });

    it('does not report access for a public organisation repository', async () => {
      expect(await orgIssues(org({ orgRepoVisibility: 'public', accessLevel: 'none' }))).toEqual(
        []
      );
    });

    it('skips ruleset findings when rulesets cannot be read or the repository is missing', async () => {
      expect(await orgIssues(org({ rulesets: [], rulesetsUnavailable: 'HTTP 403' }))).toEqual([]);
      expect(
        (
          await orgIssues(
            org({
              orgRepoId: undefined,
              rulesets: [],
              workflowProblems: ['acme/.github does not exist'],
            })
          )
        ).map((i) => i.type)
      ).toEqual(['sbom-org-workflow-invalid']);
    });

    it('ignores the organisation snapshot when the ruleset is not a source', async () => {
      const result = await evaluate(context([repo(nothing)], org({ rulesets: [] })), {
        ...PARAMS,
        detection_sources: ['committed'],
      });
      expect(result.issues.map((i) => i.type)).toEqual(['sbom-missing']);
    });

    it('counts as assessed with only organisation data', async () => {
      const result = await evaluate(context([], org()));
      expect(result.metadata?.notAssessed).toBe(false);
    });
  });

  describe('validateParameters', () => {
    it('accepts the catalog defaults', () => {
      expect(() => evaluator.validateParameters(PARAMS)).not.toThrow();
      expect(() => evaluator.validateParameters({})).not.toThrow();
    });

    it.each([
      [{ detection_sources: [] }, 'detection_sources must list at least one value'],
      [{ detection_sources: ['org-ruleset', 'magic'] }, 'unknown value(s): magic'],
      [{ accepted_formats: ['pdf'] }, 'accepted_formats has unknown value(s): pdf'],
      [{ skip_forks: 'yes' }, 'skip_forks'],
      [{ file_patterns: 'bom.json' }, 'file_patterns'],
      [{ file_patterns: ['**/{1..200000}.json'] }, 'uses braces or extglob groups'],
      [{ file_patterns: ['*(a|aa)b'] }, 'uses braces or extglob groups'],
      [{ file_patterns: ['x'.repeat(201)] }, 'is longer than 200 characters'],
      [{ file_patterns: ['*a*b*c*d*e*f*g'] }, 'has more than 6 wildcards'],
      [{ file_patterns: [''] }, 'is empty'],
      [{ file_patterns: Array(51).fill('**/bom.json') }, 'at most 50 patterns'],
    ])('rejects %p', (params, message) => {
      expect(() => evaluator.validateParameters(params)).toThrow(ParameterValidationError);
      expect(() => evaluator.validateParameters(params)).toThrow(message);
    });
  });
});

describe('canRunOrgWorkflow', () => {
  const r = (visibility: string | undefined, isPrivate = visibility !== 'public') =>
    repo(undefined, { visibility, private: isPrivate });

  it('follows GitHub’s visibility rules for ruleset workflows', () => {
    expect(canRunOrgWorkflow(r('public'), 'public')).toBe(true);
    expect(canRunOrgWorkflow(r('public'), 'internal')).toBe(false);
    expect(canRunOrgWorkflow(r('internal'), 'internal')).toBe(true);
    expect(canRunOrgWorkflow(r('private'), 'internal')).toBe(true);
    expect(canRunOrgWorkflow(r('internal'), 'private')).toBe(false);
    expect(canRunOrgWorkflow(r('private'), 'private')).toBe(true);
    expect(canRunOrgWorkflow(r('public'), undefined)).toBe(true);
  });

  it('falls back to the private flag when visibility is unknown', () => {
    expect(canRunOrgWorkflow(r(undefined, true), 'private')).toBe(true);
    expect(canRunOrgWorkflow(r(undefined, false), 'private')).toBe(false);
  });
});
