import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ALLOWED_FILES, disallowedFiles } from '../../scripts/auto-docs-guard.js';

describe('disallowedFiles', () => {
  it('allows documentation pages, the docs config and the README', () => {
    const files = [
      'website/content/docs/intro.md',
      'website/content/docs/features/new-feature.md',
      'website/docmd.config.js',
      'README.md',
    ];
    expect(disallowedFiles(files)).toEqual([]);
  });

  it('flags everything else', () => {
    const files = [
      'src/index.ts',
      '.github/workflows/ci.yml',
      'website/content/index.md',
      'website/assets/css/hubhelper.css',
      'docs/README.md',
      'package.json',
    ];
    expect(disallowedFiles(files)).toEqual(files);
  });

  it('returns nothing for no files', () => {
    expect(disallowedFiles([])).toEqual([]);
  });

  it('matches the allowed-files list in the workflow', () => {
    const workflow = readFileSync(
      path.resolve(__dirname, '../../.github/workflows/auto-docs.md'),
      'utf8'
    );
    const block = /allowed-files:\n((?:\s+- '[^']+'\n)+)/.exec(workflow)?.[1] ?? '';
    const listed = [...block.matchAll(/- '([^']+)'/g)].map((match) => match[1]);
    expect(listed).toEqual(ALLOWED_FILES);
  });
});
