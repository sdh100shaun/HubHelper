import { PolicyEngine } from '../../policy/engine.js';
import { getControlId } from '../../utils/finding-identity.js';
import { fetchRepositoryWithProtection } from '../branch-protection-fetcher.js';
import { HOSTED_VERDICT_TIMEOUT_MS } from './defaults.js';
import type { ClientForInstallation } from './owner-lookup.js';
import type { ComplianceVerdict, ProtectionAlert, ProtectionChange } from './types.js';

export type { ComplianceFinding, ComplianceVerdict } from './types.js';

/**
 * Controls a verdict can assess. The webhook path fetches only the default
 * branch's protection, so any other control would see missing or placeholder
 * data (no workflows, no pull requests) and could pass when it should not.
 */
export const VERDICT_CONTROL_IDS: ReadonlySet<string> = new Set(['HH-GH-021']);

/** The engine methods the verdict needs; lets tests substitute the engine. */
export interface VerdictEngine {
  loadPolicy(profilePath: string): Promise<void>;
  evaluate: PolicyEngine['evaluate'];
}

export interface ComplianceVerdictOptions {
  clientFor: ClientForInstallation;
  /** Policy profile to check against, e.g. the bundled `policies/branch-protection.yaml`. */
  profilePath: string;
  engine?: VerdictEngine;
  /** Override repository fetching, e.g. in tests. */
  fetchRepository?: typeof fetchRepositoryWithProtection;
}

/**
 * Re-runs the HubHelper policy engine on the one repository a change
 * affected, using its live protection settings, and turns the result into a
 * verdict for the alert. It never throws: a failure becomes not-assessed.
 */
export class ComplianceVerdictService {
  private readonly engine: VerdictEngine;
  private readonly fetchRepository: typeof fetchRepositoryWithProtection;
  private policyLoaded?: Promise<void>;

  constructor(private readonly options: ComplianceVerdictOptions) {
    this.engine = options.engine ?? new PolicyEngine();
    this.fetchRepository = options.fetchRepository ?? fetchRepositoryWithProtection;
  }

  async check(change: ProtectionChange): Promise<ComplianceVerdict> {
    if (!change.repository) {
      return notAssessed('organisation-wide change; repositories are not scanned one by one');
    }

    try {
      this.policyLoaded ??= this.engine.loadPolicy(this.options.profilePath);
      await this.policyLoaded;
    } catch (error) {
      // Try loading again next time, e.g. after the profile is fixed.
      this.policyLoaded = undefined;
      return notAssessed(`could not load policy: ${(error as Error).message}`);
    }

    try {
      const repository = await this.fetchRepository(
        this.options.clientFor(change.installationId),
        change.repository
      );
      const result = await this.engine.evaluate([repository], [], []);
      const findings = result.issues
        .filter((issue) => issue.repository === repository.full_name)
        .map((issue) => ({
          controlId: getControlId(issue.type),
          severity: issue.severity,
          description: issue.description,
        }))
        .filter((finding) => VERDICT_CONTROL_IDS.has(finding.controlId));
      const unsupported = result.policy.controls
        .filter((control) => control.state !== 'disabled' && !VERDICT_CONTROL_IDS.has(control.id))
        .map((control) => control.id);
      const assessed = result.statistics.controlsEvaluated - result.notAssessedControlIds.length;

      if (findings.length > 0) return { status: 'non-compliant', findings };
      if (unsupported.length > 0) {
        return notAssessed(
          `the profile includes controls a protection change cannot assess: ${unsupported.join(', ')}`
        );
      }
      if (assessed === 0) return notAssessed('no control in the profile could assess the change');
      return { status: 'compliant', findings: [] };
    } catch (error) {
      return notAssessed(`could not check: ${(error as Error).message}`);
    }
  }
}

function notAssessed(reason: string): ComplianceVerdict {
  return { status: 'not-assessed', reason, findings: [] };
}

/**
 * Add a verdict to an alert without holding it up for long: the hosted
 * receiver must answer GitHub within 10 seconds, so a slow check is reported
 * as not assessed rather than delaying the alert.
 */
export async function withComplianceVerdict(
  alert: ProtectionAlert,
  change: ProtectionChange,
  service: Pick<ComplianceVerdictService, 'check'> | undefined,
  timeoutMs = HOSTED_VERDICT_TIMEOUT_MS
): Promise<ProtectionAlert> {
  if (!service) return alert;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<ComplianceVerdict>((resolve) => {
    timer = setTimeout(
      () => resolve(notAssessed(`check took longer than ${timeoutMs} ms`)),
      timeoutMs
    );
  });
  try {
    const compliance = await Promise.race([service.check(change), timeout]);
    return { ...alert, compliance };
  } finally {
    clearTimeout(timer);
  }
}
