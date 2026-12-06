import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const CLI = resolve(import.meta.dirname, '../../../dist/index.js');

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
  output: string;
}

export interface Sandbox {
  dir: string;
  run: (args: string[], env?: Record<string, string>) => CliResult;
  cleanup: () => void;
}

/** Each sandbox has its own cwd and HOME, so tests never share state. */
export const createSandbox = (): Sandbox => {
  const dir = mkdtempSync(join(tmpdir(), 'hubhelper-cli-'));
  return {
    dir,
    run: (args, env = {}) => {
      const r = spawnSync(process.execPath, [CLI, ...args], {
        cwd: dir,
        encoding: 'utf-8',
        timeout: 8000,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: dir,
          NO_COLOR: '1',
          FORCE_COLOR: '0',
          ...env,
        },
      });
      return {
        code: r.status,
        stdout: r.stdout,
        stderr: r.stderr,
        output: `${r.stdout}${r.stderr}`,
      };
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
};
