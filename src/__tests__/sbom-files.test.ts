import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  describeFailure,
  formatFromContent,
  formatFromName,
  generatesSbom,
  httpStatus,
  isCommitSha,
  isWorkflowFile,
  MAX_FILE_PATTERNS,
  matchesSbomFile,
  parseWorkflow,
  RULESET_WORKFLOW_TRIGGERS,
  stripShellComments,
  unsafeFilePatternReason,
} from '../services/sbom/sbom-files.js';
import { readSbomSettings } from '../services/sbom/sbom-settings.js';

/** HH-GH-023's catalog defaults, so tests use the shipped patterns and generators. */
function catalogDefaults(): Record<string, unknown> {
  const catalog = parseYaml(readFileSync(join(process.cwd(), 'policies', 'catalog.yaml'), 'utf8'));
  const control = catalog.controls.find((c: { id: string }) => c.id === 'HH-GH-023');
  return Object.fromEntries(
    control.parameter.map((p: { id: string; default: unknown }) => [p.id, p.default])
  );
}

const defaults = readSbomSettings(catalogDefaults());

describe('matchesSbomFile', () => {
  it.each([
    'sbom.spdx.json',
    'docs/sbom/app.spdx.json',
    'bom.json',
    'build/bom.xml',
    'SBOM.JSON',
    'release/app.cdx.json',
    'app.cyclonedx.xml',
    'legal/licences.spdx',
  ])('matches %s with the default patterns', (name) => {
    expect(matchesSbomFile(name, defaults.filePatterns)).toBe(true);
  });

  it.each(['package.json', 'bomb.json', 'src/sbom.ts', 'spdx.md'])('does not match %s', (name) => {
    expect(matchesSbomFile(name, defaults.filePatterns)).toBe(false);
  });
});

describe('format detection', () => {
  it.each([
    ['app.spdx', 'spdx'],
    ['app.spdx.json', 'spdx'],
    ['dir/APP.SPDX.YAML', 'spdx'],
    ['app.cdx.json', 'cyclonedx'],
    ['app.cyclonedx.xml', 'cyclonedx'],
    ['bom.json', 'cyclonedx'],
    ['sbom.json', 'unknown'],
  ])('%s is %s by name', (name, format) => {
    expect(formatFromName(name)).toBe(format);
  });

  it('recognises SPDX and CycloneDX content', () => {
    expect(formatFromContent('{"spdxVersion": "SPDX-2.3"}')).toBe('spdx');
    expect(formatFromContent('SPDXVersion: SPDX-2.3')).toBe('spdx');
    expect(formatFromContent('{"bomFormat": "CycloneDX", "specVersion": "1.5"}')).toBe('cyclonedx');
    expect(formatFromContent('<bom xmlns="http://cyclonedx.org/schema/bom/1.5">')).toBe(
      'cyclonedx'
    );
    expect(formatFromContent('{"name": "something else"}')).toBe('unknown');
  });
});

describe('parseWorkflow', () => {
  it('collects triggers, uses and run scripts from steps and reusable jobs', () => {
    const workflow = parseWorkflow(`
on: [push, pull_request]
jobs:
  call:
    uses: acme/.github/.github/workflows/shared.yml@main
  build:
    steps:
      - uses: actions/checkout@v4
      - run: npm sbom --sbom-format spdx
      - name: no-op
`);
    expect(workflow).toEqual({
      triggers: ['push', 'pull_request'],
      uses: ['acme/.github/.github/workflows/shared.yml@main', 'actions/checkout@v4'],
      runs: ['npm sbom --sbom-format spdx'],
    });
  });

  it('reads triggers written as a string or a map', () => {
    expect(parseWorkflow('on: merge_group\njobs: {}')?.triggers).toEqual(['merge_group']);
    expect(parseWorkflow('on:\n  pull_request:\n    branches: [main]\njobs: {}')?.triggers).toEqual(
      ['pull_request']
    );
  });

  it('ignores invalid YAML, non-workflows and malformed jobs', () => {
    expect(parseWorkflow('jobs: [unclosed')).toBeUndefined();
    expect(parseWorkflow('just text')).toBeUndefined();
    expect(parseWorkflow('on: push')).toBeUndefined();
    expect(parseWorkflow('on: 5\njobs:\n  a: null\n  b:\n    steps: [null, 3]')).toEqual({
      triggers: [],
      uses: [],
      runs: [],
    });
  });
});

describe('generatesSbom', () => {
  it('finds the default generator markers, ignoring case', () => {
    const uses = (value: string) => ({ triggers: [], uses: [value], runs: [] });
    const run = (value: string) => ({ triggers: [], uses: [], runs: [value] });
    expect(generatesSbom(uses('anchore/sbom-action@abc'), defaults.workflowGenerators)).toBe(true);
    expect(generatesSbom(run('Syft dir:. -o spdx-json'), defaults.workflowGenerators)).toBe(true);
    expect(
      generatesSbom(run('npx cyclonedx-npm --output-file bom.json'), defaults.workflowGenerators)
    ).toBe(true);
    expect(generatesSbom(run('npm test'), defaults.workflowGenerators)).toBe(false);
  });

  it('ignores empty markers', () => {
    expect(generatesSbom({ triggers: [], uses: [], runs: ['anything'] }, [''])).toBe(false);
  });
});

describe('small helpers', () => {
  it('recognises workflow files and commit SHAs', () => {
    expect(isWorkflowFile('.github/workflows/ci.yml')).toBe(true);
    expect(isWorkflowFile('.github/workflows/nested/ci.yml')).toBe(false);
    expect(isWorkflowFile('workflows/ci.yml')).toBe(false);
    expect(isCommitSha('cf430e030ddbb5b0abf93d22962f4752f3646cd9')).toBe(true);
    expect(isCommitSha('main')).toBe(false);
    expect(isCommitSha(undefined)).toBe(false);
  });

  it('describes failures by status only', () => {
    const error = Object.assign(new Error('secret detail https://api.example/x?token=1'), {
      status: 403,
    });
    expect(httpStatus(error)).toBe(403);
    expect(httpStatus(new Error('x'))).toBeUndefined();
    expect(describeFailure('tree', error)).toBe('tree: HTTP 403');
    expect(describeFailure('tree', new Error('boom'))).toBe('tree could not be read');
  });
});

describe('shipped organisation templates', () => {
  const template = (path: string) =>
    readFileSync(join(process.cwd(), 'templates', 'org-github', path), 'utf8');

  it.each(['.github/workflows/sbom.yml', 'workflow-templates/sbom.yml'])(
    '%s passes HubHelper’s own checks',
    (path) => {
      const workflow = parseWorkflow(template(path));
      expect(workflow).toBeDefined();
      expect(workflow?.triggers.some((t) => RULESET_WORKFLOW_TRIGGERS.includes(t))).toBe(true);
      expect(generatesSbom(workflow!, defaults.workflowGenerators)).toBe(true);
      // Every action is pinned to a full commit SHA.
      for (const ref of workflow?.uses ?? []) {
        expect(isCommitSha(ref.split('@')[1])).toBe(true);
      }
    }
  );

  it('ships an example ruleset in evaluate mode that pins the workflow by SHA', () => {
    const ruleset = JSON.parse(template('ruleset.json'));
    expect(ruleset.enforcement).toBe('evaluate');
    const workflow = ruleset.rules[0].parameters.workflows[0];
    expect(workflow.path).toBe('.github/workflows/sbom.yml');
    expect(isCommitSha(workflow.sha)).toBe(true);
  });
});

describe('SBOM file hardening', () => {
  it('finds files inside dot directories but not in test or vendored directories', () => {
    const patterns = ['**/sbom.json', '**/*.spdx.json'];
    expect(matchesSbomFile('.sbom/sbom.json', patterns)).toBe(true);
    expect(matchesSbomFile('.github/app.spdx.json', patterns)).toBe(true);
    expect(matchesSbomFile('.sbom/other.json', patterns)).toBe(false);
    expect(matchesSbomFile('test/fixtures/sbom.json', patterns)).toBe(false);
    expect(matchesSbomFile('src/__tests__/a.spdx.json', patterns)).toBe(false);
    expect(matchesSbomFile('vendor/x/sbom.json', patterns)).toBe(false);
  });

  it.each([
    ['**/sbom.json', undefined],
    ['**/{a,b}.json', 'uses braces or extglob groups, which are not supported'],
    ['@(a|b).json', 'uses braces or extglob groups, which are not supported'],
  ])('checks pattern %p', (pattern, reason) => {
    expect(unsafeFilePatternReason(pattern)).toBe(reason);
  });

  it('drops unsafe patterns when reading settings, since collection runs before validation', () => {
    const many = Array.from({ length: MAX_FILE_PATTERNS + 5 }, (_, i) => `**/s${i}.json`);
    expect(
      readSbomSettings({ file_patterns: ['**/{1..200000}.json', '**/bom.json'] }).filePatterns
    ).toEqual(['**/bom.json']);
    expect(readSbomSettings({ file_patterns: many }).filePatterns).toHaveLength(MAX_FILE_PATTERNS);
  });

  it('strips shell comments but keeps a # inside a word', () => {
    expect(stripShellComments('echo hi # syft\n# syft .\nurl=a#b')).toBe('echo hi \n\nurl=a#b');
  });
});
