#!/usr/bin/env node
/**
 * Bundle the hosted receiver (src/hosted/lambda.ts) for AWS Lambda into
 * dist-lambda/, with the policy files the compliance verdict reads.
 * infra/template.yaml deploys that directory as it is.
 */
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outdir = join(root, 'dist-lambda');

rmSync(outdir, { recursive: true, force: true });
mkdirSync(join(outdir, 'policies'), { recursive: true });

await build({
  entryPoints: [join(root, 'src/hosted/lambda.ts')],
  outfile: join(outdir, 'lambda.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: true,
  // The Node.js Lambda runtime provides AWS SDK v3.
  external: ['@aws-sdk/*'],
  // Some bundled dependencies are CommonJS and call require().
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  logLevel: 'warning',
});

for (const file of readdirSync(join(root, 'policies'))) {
  if (file.endsWith('.yaml')) {
    cpSync(join(root, 'policies', file), join(outdir, 'policies', file));
  }
}
writeFileSync(join(outdir, 'package.json'), `${JSON.stringify({ type: 'module' }, null, 2)}\n`);

console.log(`Built ${outdir}`);
