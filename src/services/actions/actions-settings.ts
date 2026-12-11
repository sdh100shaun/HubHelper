/**
 * HH-GH-023 settings, read from the control's resolved parameters. Shared by
 * data collection and the evaluator so both apply the same rules.
 *
 * @module services/actions/actions-settings
 */

export const ACTIONS_CONTROL_ID = 'HH-GH-023';

/** Bounds on `max_depth`: each level can multiply the requests made. */
export const MIN_DEPTH = 1;
export const MAX_DEPTH = 5;

export interface ActionsSettings {
  requireRestrictedActions: boolean;
  requireShaPinningPolicy: boolean;
  forbidVerifiedCreators: boolean;
  scanRepositoryWorkflows: boolean;
  maxDepth: number;
}

/** Read HH-GH-023 parameters with their defaults; `max_depth` is clamped to its bounds. */
export function readActionsSettings(parameters: Record<string, unknown>): ActionsSettings {
  const depth = typeof parameters.max_depth === 'number' ? parameters.max_depth : 3;
  return {
    requireRestrictedActions: parameters.require_restricted_actions !== false,
    requireShaPinningPolicy: parameters.require_sha_pinning_policy !== false,
    forbidVerifiedCreators: parameters.forbid_verified_creators_wildcard === true,
    scanRepositoryWorkflows: parameters.scan_repository_workflows !== false,
    maxDepth: Number.isInteger(depth) ? Math.min(MAX_DEPTH, Math.max(MIN_DEPTH, depth)) : 3,
  };
}
