import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * Static checks on the built docs site (run `npm run docs:build` first). Reading
 * files directly needs no server or browser, so every page runs in parallel.
 */
const BUILD = resolve(import.meta.dirname, '../../../website/build');
const BASE = '/HubHelper/';

const CONTENT = resolve(import.meta.dirname, '../../../website/content/docs');

/** Every Markdown page under website/content/docs, so new pages are checked automatically. */
const docPages = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return docPages(path);
    if (!entry.name.endsWith('.md')) return [];
    return [`docs/${relative(CONTENT, path).replace(/\.md$/, '').split('\\').join('/')}`];
  });

const pages = ['', ...docPages(CONTENT).sort()];

/**
 * A link resolves only to a directory with an index.html or to a real file: a bare
 * directory exists in the build but GitHub Pages serves a 404 for it.
 */
const isBuiltPath = (urlPath: string): boolean => {
  const target = join(BUILD, urlPath.replace(/^\//, '').replace(/\/$/, ''));
  if (existsSync(join(target, 'index.html'))) return true;
  return existsSync(target) && statSync(target).isFile();
};

const isBuiltLink = (href: string, page: string): boolean => {
  const pathname = new URL(href, `https://example.test${BASE}${page ? `${page}/` : ''}`).pathname;
  // `/` would leave the /HubHelper/ project site for the github.io root.
  if (pathname === BASE.slice(0, -1)) return true;
  if (!pathname.startsWith(BASE)) return false;
  return isBuiltPath(pathname.slice(BASE.length));
};

test('internal links must resolve under the hosted base path', () => {
  expect(isBuiltLink('/HubHelper/docs/intro/', '')).toBe(true);
  expect(isBuiltLink('../../docs/intro/', 'docs/security')).toBe(true);
  expect(isBuiltLink('/docs/intro/', '')).toBe(false);
  expect(isBuiltLink('/missing/', '')).toBe(false);
  expect(isBuiltLink('/HubHelper/docs/missing/', '')).toBe(false);
  expect(isBuiltLink('/', '')).toBe(false);
  expect(isBuiltLink('/HubHelper/', '')).toBe(true);
  expect(isBuiltLink('/HubHelper/docs/', '')).toBe(false);
  expect(isBuiltLink('/HubHelper/sitemap.xml', '')).toBe(true);
});

test('the page list includes every docs page', () => {
  expect(pages).toContain('docs/intro');
  expect(pages).toContain('docs/features/policy-standards');
});

for (const page of pages) {
  test(`docs page "/${page}" is built, titled, and its internal links resolve`, () => {
    const file = join(BUILD, page, 'index.html');
    expect(existsSync(file), `${file} missing; run npm run docs:build`).toBe(true);
    const html = readFileSync(file, 'utf-8');

    expect(html).toMatch(/<title>[^<]+<\/title>/);
    expect(html).toMatch(/<h1[\s>]/);

    const hrefs = [...html.matchAll(/(?:href|src)="([^"#?]+)[^"]*"/g)].map((m) => m[1]);
    for (const href of hrefs) {
      if (/^(https?:|mailto:|data:|javascript:)/.test(href) || href.startsWith('//')) continue;
      expect(isBuiltLink(href, page), `broken link ${href} on /${page}`).toBe(true);
    }
  });
}

test('404 page and sitemap exist', () => {
  expect(existsSync(join(BUILD, '404.html'))).toBe(true);
  expect(existsSync(join(BUILD, 'sitemap.xml'))).toBe(true);
});
