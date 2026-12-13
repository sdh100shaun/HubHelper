import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  buildContext,
  candidateDocs,
  classify,
  collectCliHelp,
  commandNames,
  type DocsMapEntry,
  parseDocsMap,
} from '../../scripts/auto-docs-context.js';

const MAP: DocsMapEntry[] = [
  { match: ['src/index.ts'], docs: ['/docs/api-reference/', '/docs/getting-started/'] },
  { match: ['src/services/webhooks/**'], docs: ['/docs/features/webhook-monitoring/'] },
  { match: ['src/reporters/**'], docs: ['/docs/api-reference/'] },
];

describe('classify', () => {
  it.each([
    ['src/index.ts', 'source'],
    ['infra/template.yaml', 'source'],
    ['src/__tests__/a.test.ts', 'test'],
    ['e2e/accessibility.spec.ts', 'test'],
    ['website/content/docs/intro.md', 'docs'],
    ['README.md', 'docs'],
    ['policies/catalog.yaml', 'policy'],
    ['.github/workflows/ci.yml', 'config'],
    ['package.json', 'config'],
    ['scripts/x.sh', 'other'],
  ])('classifies %s as %s', (file, kind) => {
    expect(classify(file)).toBe(kind);
  });
});

describe('parseDocsMap', () => {
  it('parses a valid map', () => {
    const text = "- match: ['src/**']\n  docs: ['/docs/intro/']\n";
    expect(parseDocsMap(text)).toEqual([{ match: ['src/**'], docs: ['/docs/intro/'] }]);
  });

  it('rejects a map that is not a list', () => {
    expect(() => parseDocsMap('match: []')).toThrow('must be a list');
  });

  it('rejects entries without string lists', () => {
    expect(() => parseDocsMap('- match: src/**\n  docs: []')).toThrow('entry 1');
    expect(() => parseDocsMap('- null')).toThrow('entry 1');
  });

  it('accepts the repository docs map, and every page it names exists', () => {
    const root = path.resolve(__dirname, '../..');
    const map = parseDocsMap(readFileSync(path.join(root, '.github/docs-map.yml'), 'utf8'));
    expect(map.length).toBeGreaterThan(0);
    for (const page of map.flatMap((entry) => entry.docs)) {
      const file = path.join(root, 'website/content', `${page.replace(/\/$/, '')}.md`);
      expect(() => readFileSync(file)).not.toThrow();
    }
  });
});

describe('candidateDocs', () => {
  it('collects pages for matching files in map order without duplicates', () => {
    const files = ['src/reporters/json-reporter.ts', 'src/index.ts'];
    expect(candidateDocs(files, MAP)).toEqual(['/docs/api-reference/', '/docs/getting-started/']);
  });

  it('matches nested paths with **', () => {
    expect(candidateDocs(['src/services/webhooks/notifiers/slack.ts'], MAP)).toEqual([
      '/docs/features/webhook-monitoring/',
    ]);
  });

  it('returns nothing when no entry matches', () => {
    expect(candidateDocs(['src/utils/concurrency.ts'], MAP)).toEqual([]);
  });
});

describe('buildContext', () => {
  it('ignores tests when choosing pages and notes docs changes', () => {
    const context = buildContext(
      ['src/__tests__/index.test.ts', 'src/reporters/a.ts', 'website/content/docs/intro.md'],
      MAP
    );
    expect(context.candidateDocs).toEqual(['/docs/api-reference/']);
    expect(context.docsTouched).toBe(true);
    expect(context.changedFiles).toEqual([
      { path: 'src/__tests__/index.test.ts', kind: 'test' },
      { path: 'src/reporters/a.ts', kind: 'source' },
      { path: 'website/content/docs/intro.md', kind: 'docs' },
    ]);
  });

  it('reports untouched docs', () => {
    expect(buildContext(['src/index.ts'], MAP).docsTouched).toBe(false);
  });

  it('records the pull request number when given', () => {
    expect(buildContext([], MAP, 42).pullRequestNumber).toBe(42);
    expect(buildContext([], MAP)).not.toHaveProperty('pullRequestNumber');
  });
});

const ROOT_HELP = `Usage: hubhelper [options] [command]

Options:
  -h, --help                display help for command

Commands:
  analyze [options]         Analyze organization activity and detect
                            security issues
  list                      Manage repository lists
  help [command]            display help for command
`;

const LIST_HELP = `Usage: hubhelper list [options] [command]

Commands:
  create [options] <name>   Create a new repository list
  help [command]            display help for command
`;

describe('commandNames', () => {
  it('lists commands, skipping help and wrapped description lines', () => {
    expect(commandNames(ROOT_HELP)).toEqual(['analyze', 'list']);
  });

  it('returns nothing when there is no Commands section', () => {
    expect(commandNames('Usage: hubhelper analyze [options]\n')).toEqual([]);
  });
});

describe('collectCliHelp', () => {
  it('collects help for every command and subcommand', () => {
    const outputs: Record<string, string> = {
      '': ROOT_HELP,
      analyze: 'Usage: hubhelper analyze [options]\n',
      list: LIST_HELP,
      'list create': 'Usage: hubhelper list create [options] <name>\n',
    };
    const calls: string[] = [];
    const text = collectCliHelp((args) => {
      calls.push(args.join(' '));
      return outputs[args.join(' ')];
    });
    expect(calls).toEqual(['', 'analyze', 'list', 'list create']);
    expect(text).toContain('$ hubhelper --help\nUsage: hubhelper [options] [command]');
    expect(text).toContain('$ hubhelper list create --help\nUsage: hubhelper list create');
  });
});
