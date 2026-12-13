/**
 * HH-GH-023 settings, read from the control's resolved parameters. Shared by
 * data collection and the evaluator so both apply the same rules.
 *
 * @module services/sbom/sbom-settings
 */

import type { SbomFormat, SbomSource } from '../../types/index.js';
import {
  MAX_FILE_PATTERNS,
  SBOM_FORMATS,
  SBOM_SOURCES,
  unsafeFilePatternReason,
} from './sbom-files.js';

export const SBOM_CONTROL_ID = 'HH-GH-023';

/** HH-GH-023 parameters after defaults, as both collection and the evaluator read them. */
export interface SbomSettings {
  sources: SbomSource[];
  orgWorkflowPath: string;
  requireShaPinnedRuleset: boolean;
  acceptedFormats: SbomFormat[];
  filePatterns: string[];
  workflowGenerators: string[];
  skipWithoutDependencies: boolean;
  skipForks: boolean;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/**
 * Read HH-GH-023 parameters, keeping only recognised sources and formats and safe file patterns.
 * Collection runs before the evaluator validates parameters, so unsafe patterns are dropped here
 * too; the evaluator then rejects the profile with a reason.
 */
export function readSbomSettings(parameters: Record<string, unknown>): SbomSettings {
  const sources = stringArray(parameters.detection_sources).filter((source): source is SbomSource =>
    (SBOM_SOURCES as readonly string[]).includes(source)
  );
  const formats = stringArray(parameters.accepted_formats).filter((format): format is SbomFormat =>
    (SBOM_FORMATS as readonly string[]).includes(format)
  );
  return {
    sources,
    orgWorkflowPath:
      typeof parameters.org_workflow_path === 'string'
        ? parameters.org_workflow_path
        : '.github/workflows/sbom.yml',
    requireShaPinnedRuleset: parameters.require_sha_pinned_ruleset !== false,
    acceptedFormats: formats,
    filePatterns: stringArray(parameters.file_patterns)
      .filter((pattern) => unsafeFilePatternReason(pattern) === undefined)
      .slice(0, MAX_FILE_PATTERNS),
    workflowGenerators: stringArray(parameters.workflow_generators),
    skipWithoutDependencies: parameters.skip_without_dependencies !== false,
    skipForks: parameters.skip_forks !== false,
  };
}
