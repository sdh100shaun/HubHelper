import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAnalysisPolicy } from '../cli/analyze-policy.js';
import { PolicyEngine } from '../policy/engine.js';

const BUNDLED_DIR = join(process.cwd(), 'policies');
const CATALOG_PATH = join(BUNDLED_DIR, 'catalog.yaml');

/** Write a profile that tailors controls' states, pointing at the real catalog. */
function writeProfile(dir: string, tailoring: string): string {
  const profilePath = join(dir, 'tailored.yaml');
  writeFileSync(
    profilePath,
    `metadata:
  title: Tailored test profile
  version: "1.0.0"
catalog-ref:
  href: ${JSON.stringify(CATALOG_PATH)}
  version: "1.0.0"
controls:
  include:
    - HH-GH-004
    - HH-GH-005
    - HH-GH-006
  tailoring:
${tailoring}
scope:
  lookback-days: 30
`
  );
  return profilePath;
}

describe('PolicyEngine.includesControl', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'hubhelper-includes-'));
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('answers false before a policy is loaded', () => {
    expect(new PolicyEngine().includesControl('HH-GH-001')).toBe(false);
  });

  it('answers true for controls in the default profile and false for others', async () => {
    const engine = new PolicyEngine();
    await engine.loadPolicy(join(BUNDLED_DIR, 'default.yaml'));

    expect(engine.includesControl('HH-GH-001')).toBe(true);
    expect(engine.includesControl('HH-GH-004')).toBe(true);
    // HH-GH-021 is only in the branch-protection profile.
    expect(engine.includesControl('HH-GH-021')).toBe(false);
    expect(engine.includesControl('HH-GH-999')).toBe(false);
  });

  it('treats disabled controls as not included and review controls as included', async () => {
    const profilePath = writeProfile(
      workDir,
      `    - control-id: HH-GH-005
      state: disabled
    - control-id: HH-GH-006
      state: review`
    );
    const engine = new PolicyEngine();
    await engine.loadPolicy(profilePath);

    expect(engine.includesControl('HH-GH-004')).toBe(true);
    expect(engine.includesControl('HH-GH-005')).toBe(false);
    expect(engine.includesControl('HH-GH-006')).toBe(true);
  });
});

describe('PolicyEngine.getControlParameters', () => {
  it('gives the resolved parameters of an included control and nothing otherwise', async () => {
    const engine = new PolicyEngine();
    expect(engine.getControlParameters('HH-GH-023')).toBeUndefined();

    await engine.loadPolicy(join(BUNDLED_DIR, 'strict.yaml'));
    expect(engine.getControlParameters('HH-GH-023')).toMatchObject({
      detection_sources: ['org-ruleset'],
      org_workflow_path: '.github/workflows/sbom.yml',
      require_sha_pinned_ruleset: true,
    });
    expect(engine.getControlParameters('HH-GH-021')).toBeUndefined();
  });

  it('includes HH-GH-023 in both bundled profiles, at high severity in strict', async () => {
    for (const [profile, severity] of [
      ['default', 'medium'],
      ['strict', 'high'],
    ]) {
      const engine = new PolicyEngine();
      await engine.loadPolicy(join(BUNDLED_DIR, `${profile}.yaml`));
      const control = engine.getPolicy()?.controls.find((c) => c.id === 'HH-GH-023');
      expect(control?.severity).toBe(severity);
    }
  });
});

describe('HH-GH-024 in the bundled profiles', () => {
  it('runs in both, with strict forbidding the verified-creator wildcard at high severity', async () => {
    const expected = { default: ['medium', false], strict: ['high', true] } as const;
    for (const [profile, [severity, forbid]] of Object.entries(expected)) {
      const engine = new PolicyEngine();
      await engine.loadPolicy(join(BUNDLED_DIR, `${profile}.yaml`));
      expect(engine.getControlParameters('HH-GH-024')).toMatchObject({
        forbid_verified_creators_wildcard: forbid,
        scan_repository_workflows: true,
        max_depth: 3,
      });
      const control = engine.getPolicy()?.controls.find((c) => c.id === 'HH-GH-024');
      expect(control?.severity).toBe(severity);
    }
  });

  it('passes collected Actions data to the evaluator', async () => {
    const engine = new PolicyEngine();
    await engine.loadPolicy(join(BUNDLED_DIR, 'default.yaml'));
    const result = await engine.evaluate([], [], [], [], undefined, {
      actionsSupplyChain: {
        org: 'acme',
        policy: { allowedActions: 'all', shaPinningRequired: true },
        actions: [],
        workflowsScanned: 0,
        actionsNotChecked: 0,
        repositoriesNotScanned: [],
      },
    });
    expect(result.issues.map((i) => i.type)).toContain('actions-policy-unrestricted');
  });
});

describe('loadAnalysisPolicy', () => {
  it('loads the default profile when none is given', async () => {
    const { engine, profilePath } = await loadAnalysisPolicy(undefined, {
      bundledDir: BUNDLED_DIR,
    });

    expect(profilePath).toMatch(/policies[\\/]default\.yaml$/);
    expect(engine.getPolicy()).not.toBeNull();
    expect(engine.includesControl('HH-GH-001')).toBe(true);
  });

  it('resolves a built-in profile name and loads it into the engine from the factory', async () => {
    const engine = new PolicyEngine();
    const loadSpy = jest.spyOn(engine, 'loadPolicy');

    const result = await loadAnalysisPolicy('strict', {
      bundledDir: BUNDLED_DIR,
      createEngine: () => engine,
    });

    expect(result.engine).toBe(engine);
    expect(result.profilePath).toMatch(/policies[\\/]strict\.yaml$/);
    expect(loadSpy).toHaveBeenCalledWith(result.profilePath);
  });

  it('rejects a profile that does not exist without creating an engine', async () => {
    const createEngine = jest.fn(() => new PolicyEngine());

    await expect(
      loadAnalysisPolicy('missing-profile.yaml', { bundledDir: BUNDLED_DIR, createEngine })
    ).rejects.toThrow();
    expect(createEngine).not.toHaveBeenCalled();
  });

  it('passes on errors from loading an invalid profile', async () => {
    const engine = new PolicyEngine();
    jest.spyOn(engine, 'loadPolicy').mockRejectedValue(new Error('invalid profile'));

    await expect(
      loadAnalysisPolicy('default', { bundledDir: BUNDLED_DIR, createEngine: () => engine })
    ).rejects.toThrow('invalid profile');
  });
});
