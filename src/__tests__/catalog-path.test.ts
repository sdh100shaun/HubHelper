import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PolicyEngine } from '../policy/engine.js';
import { PolicyLoadError } from '../policy/errors.js';
import { resolveCatalogPath } from '../policy/loader.js';

/**
 * A profile in `<root>/work/policies` with the current directory set to `<root>/work`,
 * and a catalog outside the working directory in `<root>/outside`.
 */
describe('resolveCatalogPath', () => {
  let root: string;
  let work: string;
  let profilePath: string;
  let outsideCatalog: string;
  const originalCwd = process.cwd();

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'hubhelper-catalog-')));
    work = join(root, 'work');
    mkdirSync(join(work, 'policies', 'generated'), { recursive: true });
    mkdirSync(join(root, 'outside'));
    writeFileSync(join(work, 'policies', 'catalog.yaml'), 'x: 1\n');
    writeFileSync(join(work, 'shared-catalog.yml'), 'x: 1\n');
    writeFileSync(join(work, 'policies', 'catalog.json'), '{}');
    outsideCatalog = join(root, 'outside', 'catalog.yaml');
    writeFileSync(outsideCatalog, 'x: 1\n');
    profilePath = join(work, 'policies', 'profile.yaml');
    process.chdir(work);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(root, { recursive: true, force: true });
  });

  it('accepts a catalog beside the profile', async () => {
    await expect(resolveCatalogPath('./catalog.yaml', profilePath)).resolves.toBe(
      join(work, 'policies', 'catalog.yaml')
    );
  });

  it('accepts a catalog in a parent directory that is inside the working directory', async () => {
    const generated = join(work, 'policies', 'generated', 'p.yaml');
    await expect(resolveCatalogPath('../catalog.yaml', generated)).resolves.toBe(
      join(work, 'policies', 'catalog.yaml')
    );
    await expect(resolveCatalogPath('../shared-catalog.yml', profilePath)).resolves.toBe(
      join(work, 'shared-catalog.yml')
    );
  });

  it('accepts a catalog beside a profile outside the working directory (bundled profiles)', async () => {
    const bundledProfile = join(root, 'outside', 'default.yaml');
    await expect(resolveCatalogPath('./catalog.yaml', bundledProfile)).resolves.toBe(
      outsideCatalog
    );
  });

  it('rejects a relative path that leaves both allowed directories', async () => {
    await expect(resolveCatalogPath('../../outside/catalog.yaml', profilePath)).rejects.toThrow(
      /must be an existing \.yaml or \.yml file in the profile's directory or the current directory/
    );
  });

  it('rejects an absolute path outside both allowed directories', async () => {
    await expect(resolveCatalogPath(outsideCatalog, profilePath)).rejects.toBeInstanceOf(
      PolicyLoadError
    );
  });

  it('rejects a symbolic link that points outside the allowed directories', async () => {
    symlinkSync(outsideCatalog, join(work, 'policies', 'linked.yaml'));
    await expect(resolveCatalogPath('./linked.yaml', profilePath)).rejects.toThrow(
      /must be an existing \.yaml or \.yml file/
    );
  });

  it('rejects other file types and null bytes', async () => {
    await expect(resolveCatalogPath('./catalog.json', profilePath)).rejects.toThrow(
      /\.yaml or \.yml/
    );
    await expect(resolveCatalogPath('./catalog\0.yaml', profilePath)).rejects.toThrow(
      /\.yaml or \.yml/
    );
  });

  it('accepts a catalog whose name starts with two dots', async () => {
    writeFileSync(join(work, 'policies', '..catalog.yaml'), 'x: 1\n');
    await expect(resolveCatalogPath('./..catalog.yaml', profilePath)).resolves.toBe(
      join(work, 'policies', '..catalog.yaml')
    );
  });

  it('does not reveal whether a file outside the allowed directories exists', async () => {
    const missing = resolveCatalogPath('../../outside/missing.yaml', profilePath);
    const present = resolveCatalogPath('../../outside/catalog.yaml', profilePath);
    const [missingError, presentError] = await Promise.all([
      missing.catch((e) => e),
      present.catch((e) => e),
    ]);
    const withoutHref = (message: string) => message.replace(/"[^"]*"/, '"<href>"');
    expect(withoutHref(missingError.message)).toBe(withoutHref(presentError.message));
    expect(missingError.message).not.toContain('not found');
  });

  it('does not reveal through a symbolic link whether a file outside exists', async () => {
    symlinkSync(join(root, 'outside'), join(work, 'policies', 'escape'));
    const [missingError, presentError] = await Promise.all([
      resolveCatalogPath('./escape/missing.yaml', profilePath).catch((e) => e),
      resolveCatalogPath('./escape/catalog.yaml', profilePath).catch((e) => e),
    ]);
    const withoutHref = (message: string) => message.replace(/"[^"]*"/, '"<href>"');

    expect(presentError).toBeInstanceOf(PolicyLoadError);
    expect(withoutHref(missingError.message)).toBe(withoutHref(presentError.message));
    expect(missingError.message).not.toContain('not found');
  });

  it('accepts an absolute path spelled through a symbolic link to the working directory', async () => {
    const alias = join(root, 'alias');
    symlinkSync(work, alias);
    await expect(
      resolveCatalogPath(join(alias, 'policies', 'catalog.yaml'), profilePath)
    ).resolves.toBe(join(work, 'policies', 'catalog.yaml'));
  });

  it('reports a missing catalog with the same message, without its absolute path', async () => {
    const error = await resolveCatalogPath('./missing.yaml', profilePath).catch((e) => e);
    expect(error).toBeInstanceOf(PolicyLoadError);
    expect(error.message).toBe(
      'Catalog reference "./missing.yaml" must be an existing .yaml or .yml file in the ' +
        "profile's directory or the current directory"
    );
  });

  it('gives the same message for dangling, looping and outside links', async () => {
    const policies = join(work, 'policies');
    symlinkSync(outsideCatalog, join(policies, 'present.yaml'));
    symlinkSync(join(root, 'outside', 'absent'), join(policies, 'absent.yaml'));
    symlinkSync(join(policies, 'loop-b.yaml'), join(policies, 'loop-a.yaml'));
    symlinkSync(join(policies, 'loop-a.yaml'), join(policies, 'loop-b.yaml'));
    symlinkSync(join(root, 'no-such-dir'), join(policies, 'gone'));

    const hrefs = ['./present.yaml', './absent.yaml', './loop-a.yaml', './gone/x.yaml'];
    const messages = await Promise.all(
      hrefs.map((href) =>
        resolveCatalogPath(href, profilePath).then(
          () => 'accepted',
          (e: Error) => e.message.replace(/"[^"]*"/, '"<href>"')
        )
      )
    );

    expect(new Set(messages).size).toBe(1);
    expect(messages[0]).toContain('must be an existing .yaml or .yml file');
  });

  it('stops PolicyEngine.loadPolicy from loading a catalog outside the allowed directories', async () => {
    writeFileSync(
      profilePath,
      `metadata:
  title: Untrusted profile
  version: "1.0.0"
catalog-ref:
  href: ${JSON.stringify(outsideCatalog)}
  version: "1.0.0"
controls:
  include: []
scope:
  lookback-days: 30
`
    );
    await expect(new PolicyEngine().loadPolicy(profilePath)).rejects.toBeInstanceOf(
      PolicyLoadError
    );
  });
});
