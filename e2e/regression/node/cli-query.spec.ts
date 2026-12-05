import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { createSandbox } from './cli-helper.js';

test.describe('query --from validation', () => {
  test('missing file is reported', () => {
    const sb = createSandbox();
    const r = sb.run(['query', '--from', 'nope.json']);
    sb.cleanup();
    expect(r.code).toBe(1);
    expect(r.output).toContain('Failed to load analysis file');
  });

  test('path traversal is blocked', () => {
    const sb = createSandbox();
    const r = sb.run(['query', '--from', '../../etc/passwd.json']);
    sb.cleanup();
    expect(r.code).toBe(1);
    expect(r.output).toContain('path traversal');
  });

  test('non-JSON extension is rejected', () => {
    const sb = createSandbox();
    writeFileSync(join(sb.dir, 'a.txt'), '{}');
    const r = sb.run(['query', '--from', 'a.txt']);
    sb.cleanup();
    expect(r.code).toBe(1);
    expect(r.output).toContain('Invalid file extension');
  });

  test('wrong-shaped JSON is rejected', () => {
    const sb = createSandbox();
    writeFileSync(join(sb.dir, 'bad.json'), '{"hello":"world"}');
    const r = sb.run(['query', '--from', 'bad.json']);
    sb.cleanup();
    expect(r.code).toBe(1);
    expect(r.output).toContain('Invalid analysis file format');
  });
});
