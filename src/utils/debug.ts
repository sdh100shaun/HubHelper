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

/**
 * Text for logging a caught error: the message only, or the stack trace in
 * debug mode. Use this instead of passing an Error to `console.*`, which
 * always prints the stack.
 */
export function formatError(error: unknown): string {
  if (error instanceof Error) {
    return isDebugMode() && error.stack ? error.stack : error.message;
  }
  return String(error);
}
