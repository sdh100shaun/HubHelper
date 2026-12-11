import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PolicyLoadError, PolicyValidationError } from '../policy/errors.js';
import { loadCatalog, loadCatalogForProfile, loadProfile } from '../policy/loader.js';
import type { Profile } from '../policy/types.js';

describe('policy loader error handling', () => {
  let dir: string;
  const originalCwd = process.cwd();

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'hubhelper-loader-')));
    process.chdir(dir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  const write = (name: string, content: string): string => {
    const filePath = join(dir, name);
    writeFileSync(filePath, content);
    return filePath;
  };

  describe.each([
    ['loadCatalog', loadCatalog, 'Catalog'],
    ['loadProfile', loadProfile, 'Profile'],
  ] as const)('%s', (_name, load, label) => {
    it('reports a missing file as a load error', async () => {
      // Under Jest, fs errors come from another realm, so only the error type is stable here.
      await expect(load(join(dir, 'missing.yaml'))).rejects.toBeInstanceOf(PolicyLoadError);
    });

    it('reports invalid YAML', async () => {
      const filePath = write('bad.yaml', 'key: [unclosed\n');
      await expect(load(filePath)).rejects.toThrow('Failed to parse YAML');
    });

    it('reports a schema validation failure', async () => {
      const filePath = write('wrong.yaml', 'not: a policy\n');
      await expect(load(filePath)).rejects.toBeInstanceOf(PolicyValidationError);
    });

    it('wraps other read errors', async () => {
      // Reading a directory fails with EISDIR rather than ENOENT.
      await expect(load(dir)).rejects.toThrow(`Failed to load ${label.toLowerCase()}`);
    });
  });

  it('rejects a catalog whose version does not match the profile', async () => {
    const realCatalog = readFileSync(join(originalCwd, 'policies', 'catalog.yaml'), 'utf-8');
    write('catalog.yaml', realCatalog.replace('version: "1.0.0"', 'version: "2.0.0"'));
    const profile = {
      'catalog-ref': { href: './catalog.yaml', version: '1.0.0' },
    } as Profile;

    await expect(loadCatalogForProfile(profile, join(dir, 'profile.yaml'))).rejects.toThrow(
      PolicyLoadError
    );
    await expect(loadCatalogForProfile(profile, join(dir, 'profile.yaml'))).rejects.toThrow(
      'Catalog version mismatch'
    );
  });
});
