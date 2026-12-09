/**
 * Gathers the facts the auto-docs agent works from (.github/workflows/auto-docs.md).
 *
 * Usage (Node 24 runs TypeScript directly; run after `npm run build`):
 *   node scripts/auto-docs-context.ts <base-sha> <head-sha> <out-dir> [pr-number]
 *
 * Writes to <out-dir>:
 *   context.json    PR number, changed files by kind, candidate doc pages, whether docs
 *                   were touched
 *   diff.patch      the pull request's diff, without lockfiles and generated files
 *   cli-help.txt    `--help` for every CLI command, from the built head
 *
 * Runs outside the agent's sandbox, so the agent gets facts it cannot get wrong
 * (flags, defaults) instead of inferring them from the diff.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

export interface DocsMapEntry {
  match: string[];
  docs: string[];
}

export type FileKind = 'source' | 'test' | 'docs' | 'policy' | 'config' | 'other';

export interface ChangedFile {
  path: string;
  kind: FileKind;
}

export interface AutoDocsContext {
  pullRequestNumber?: number;
  changedFiles: ChangedFile[];
  candidateDocs: string[];
  docsTouched: boolean;
  newDocPagesDir: string;
}

/** Files left out of the diff the agent reads: noise, not behaviour. */
const DIFF_EXCLUDES = [':(exclude)package-lock.json', ':(exclude)**/package-lock.json'];

export function classify(file: string): FileKind {
  if (/(^|\/)__tests__\/|\.test\.ts$|^e2e\//.test(file)) return 'test';
  if (file.startsWith('website/') || file === 'README.md') return 'docs';
  if (file.startsWith('policies/')) return 'policy';
  if (file.startsWith('src/') || file.startsWith('infra/')) return 'source';
  if (file.startsWith('.github/') || /^[^/]+\.(json|ya?ml|js|mjs)$/.test(file)) return 'config';
  return 'other';
}

export function parseDocsMap(text: string): DocsMapEntry[] {
  const raw: unknown = parse(text);
  if (!Array.isArray(raw)) throw new Error('docs map must be a list');
  return raw.map((entry, index) => {
    const { match, docs } = (entry ?? {}) as Partial<DocsMapEntry>;
    const isStrings = (value: unknown) =>
      Array.isArray(value) && value.every((item) => typeof item === 'string');
    if (!isStrings(match) || !isStrings(docs)) {
      throw new Error(`docs map entry ${index + 1} needs string lists "match" and "docs"`);
    }
    return { match: match as string[], docs: docs as string[] };
  });
}

/** Doc pages for the changed files, in docs-map order, without duplicates. */
export function candidateDocs(files: string[], map: DocsMapEntry[]): string[] {
  const pages = new Set<string>();
  for (const entry of map) {
    const hit = files.some((file) => entry.match.some((glob) => path.matchesGlob(file, glob)));
    if (hit) for (const page of entry.docs) pages.add(page);
  }
  return [...pages];
}

export function buildContext(
  files: string[],
  map: DocsMapEntry[],
  pullRequestNumber?: number
): AutoDocsContext {
  const changedFiles = files.map((file) => ({ path: file, kind: classify(file) }));
  const relevant = changedFiles.filter((f) => f.kind !== 'test').map((f) => f.path);
  return {
    ...(pullRequestNumber ? { pullRequestNumber } : {}),
    changedFiles,
    candidateDocs: candidateDocs(relevant, map),
    docsTouched: changedFiles.some((f) => f.kind === 'docs'),
    newDocPagesDir: 'website/content/docs/features/',
  };
}

/** Command names listed under "Commands:" in commander's help text, without `help`. */
export function commandNames(helpText: string): string[] {
  const section = helpText.split(/^Commands:\s*$/m)[1] ?? '';
  const names: string[] = [];
  for (const line of section.split('\n')) {
    const match = /^ {2}([a-z][\w-]*)/.exec(line);
    if (match && match[1] !== 'help') names.push(match[1]);
  }
  return names;
}

function runCli(args: string[]): string {
  return execFileSync(process.execPath, ['dist/index.js', ...args, '--help'], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });
}

/** `--help` for the CLI and each command, one level of subcommands deep. */
export function collectCliHelp(run: (args: string[]) => string = runCli): string {
  const sections: string[] = [];
  const add = (args: string[]) => {
    const text = run(args);
    sections.push(`$ hubhelper ${[...args, '--help'].join(' ')}\n${text.trimEnd()}\n`);
    return text;
  };
  const root = add([]);
  for (const command of commandNames(root)) {
    const text = add([command]);
    for (const sub of commandNames(text)) add([command, sub]);
  }
  return sections.join('\n');
}

function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function main(argv: string[]): void {
  const [base, head, outDir, prArg] = argv;
  if (!base || !head || !outDir) {
    throw new Error(
      'usage: node scripts/auto-docs-context.ts <base-sha> <head-sha> <out-dir> [pr-number]'
    );
  }
  const pullRequestNumber = prArg ? Number.parseInt(prArg, 10) : undefined;
  mkdirSync(outDir, { recursive: true });

  const range = `${base}...${head}`;
  const files = git(['diff', '--name-only', range]).split('\n').filter(Boolean);
  const map = parseDocsMap(readFileSync('.github/docs-map.yml', 'utf8'));

  writeFileSync(
    path.join(outDir, 'context.json'),
    `${JSON.stringify(buildContext(files, map, pullRequestNumber), null, 2)}\n`
  );
  writeFileSync(path.join(outDir, 'diff.patch'), git(['diff', range, '--', '.', ...DIFF_EXCLUDES]));
  writeFileSync(path.join(outDir, 'cli-help.txt'), collectCliHelp());
}

// Run only as a script, not when a test imports it. `import.meta` is avoided
// because the test runner compiles this file to CommonJS.
if (process.argv[1]?.endsWith('auto-docs-context.ts')) {
  main(process.argv.slice(2));
}
