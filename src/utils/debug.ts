/**
 * Debug mode
 *
 * Off by default. When on, error output includes stack traces, which show
 * install and source paths. Turn it on with the global `--debug` flag or
 * the `HUBHELPER_DEBUG` environment variable (`1`, `true` or `yes`).
 *
 * @module utils/debug
 */

const TRUTHY = new Set(['1', 'true', 'yes']);

let debugFlag = false;

/** Set by the CLI from the global `--debug` flag. */
export function setDebugMode(enabled: boolean): void {
  debugFlag = enabled;
}

/** Whether debug output is on, from the flag or the environment. */
export function isDebugMode(): boolean {
  const fromEnv = process.env.HUBHELPER_DEBUG?.trim().toLowerCase();
  return debugFlag || (fromEnv !== undefined && TRUTHY.has(fromEnv));
}
