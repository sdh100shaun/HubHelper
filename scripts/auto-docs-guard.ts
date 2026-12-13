/**
 * Checks that commits pushed by the auto-docs workflow only touch documentation.
 *
 * Usage (Node 24 runs TypeScript directly):
 *   git diff-tree --no-commit-id --name-only -r <sha> | node scripts/auto-docs-guard.ts
 *
 * Reads changed paths on stdin, one per line. Exits 1 and lists the offending
 * paths if any fall outside ALLOWED_FILES. The workflow's safe output enforces
 * the same list; this is a second, independent check in CI.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Keep in step with `allowed-files` in .github/workflows/auto-docs.md. */
export const ALLOWED_FILES = ['website/content/docs/**', 'website/docmd.config.js', 'README.md'];

export function disallowedFiles(files: string[], allowed: string[] = ALLOWED_FILES): string[] {
  return files.filter((file) => !allowed.some((glob) => path.matchesGlob(file, glob)));
}

// Run only as a script, not when a test imports it. `import.meta` is avoided
// because the test runner compiles this file to CommonJS.
if (process.argv[1]?.endsWith('auto-docs-guard.ts')) {
  const files = readFileSync(0, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const bad = disallowedFiles(files);
  if (bad.length > 0) {
    process.stderr.write(
      `auto-docs commits may only change ${ALLOWED_FILES.join(', ')}. Found:\n` +
        bad.map((file) => `  ${file}\n`).join('')
    );
    process.exit(1);
  }
  process.stdout.write(`${files.length} file(s) checked; all are documentation.\n`);
}
