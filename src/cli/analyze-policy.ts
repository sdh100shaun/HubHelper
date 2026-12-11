/**
 * Policy loading for the `analyze` command.
 *
 * The policy is loaded before any GitHub data is fetched, so that a missing
 * or invalid profile fails at once instead of after a full organisation
 * fetch, and so that fetching can be limited to what the profile's controls
 * need (see `PolicyEngine.includesControl`).
 *
 * @module cli/analyze-policy
 */

import { PolicyEngine } from '../policy/engine.js';
import { resolveProfilePath } from '../policy/profile-resolver.js';

export interface LoadedAnalysisPolicy {
  engine: PolicyEngine;
  profilePath: string;
}

export interface AnalysisPolicyOptions {
  /** Directory holding the bundled profiles (`policies/`). */
  bundledDir: string;
  /** Factory for the engine; tests replace it. */
  createEngine?: () => PolicyEngine;
}

/**
 * Resolve the profile named by `--profile` (a built-in name or a path) and
 * load it into a new policy engine. Errors from resolving or loading are
 * passed to the caller unchanged.
 */
export async function loadAnalysisPolicy(
  profile: string | undefined,
  options: AnalysisPolicyOptions
): Promise<LoadedAnalysisPolicy> {
  const profilePath = resolveProfilePath(profile, { bundledDir: options.bundledDir });
  const engine = options.createEngine ? options.createEngine() : new PolicyEngine();
  await engine.loadPolicy(profilePath);
  return { engine, profilePath };
}
