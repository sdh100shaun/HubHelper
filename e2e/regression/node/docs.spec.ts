import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * Static checks on the built docs site (run `npm run docs:build` first). Reading
 * files directly needs no server or browser, so every page runs in parallel.
 */
const BUILD = resolve(import.meta.dirname, '../../../website/build');
const BASE = '/HubHelper/';

const pages = [
  '',
  'docs/intro',
  'docs/getting-started',
  'docs/authentication',
  'docs/github-app',
  'docs/security',
  'docs/api-reference',
  'docs/contributing',
  'docs/agentic-workflows',
  'docs/features/ai-integration',
  'docs/features/bring-your-own-policy',
  'docs/features/copilot-insights',
  'docs/features/policy-standards',
];

const fileFor = (urlPath: string): string => {
  const rel = urlPath.replace(/^\//, '').replace(/\/$/, '');
  const dirIndex = join(BUILD, rel, 'index.html');
  return existsSync(dirIndex) ? dirIndex : join(BUILD, rel);
};

const isBuiltLink = (href: string, page: string): boolean => {
  const pathname = new URL(href, `https://example.test${BASE}${page ? `${page}/` : ''}`).pathname;
  if (pathname === '/' || pathname === BASE.slice(0, -1)) return true;
  if (!pathname.startsWith(BASE)) return false;
  return existsSync(fileFor(pathname.slice(BASE.length)));
};

test('internal links must resolve under the hosted base path', () => {
  expect(isBuiltLink('/HubHelper/docs/intro/', '')).toBe(true);
  expect(isBuiltLink('../../docs/intro/', 'docs/security')).toBe(true);
  expect(isBuiltLink('/docs/intro/', '')).toBe(false);
  expect(isBuiltLink('/missing/', '')).toBe(false);
  expect(isBuiltLink('/HubHelper/docs/missing/', '')).toBe(false);
  expect(isBuiltLink('/', '')).toBe(true);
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
