/**
 * Policy Engine
 *
 * Orchestrates policy-driven security analysis by:
 * 1. Loading catalog and profile
 * 2. Resolving policy (merging catalog + profile)
 * 3. Executing evaluators in dependency order
 * 4. Collecting and returning results
 *
 * @module policy/engine
 */

import type { CopilotUsageModel } from '../services/copilot/model.js';
import type {
  PullRequest,
  Repository,
  SecurityIssue,
  UserProfile,
  WorkflowRun,
} from '../types/index.js';
import { EvaluatorError } from './errors.js';
import { evaluatorRegistry } from './evaluator-registry.js';
import { loadCatalogForProfile, loadProfile } from './loader.js';
import { resolvePolicy } from './resolver.js';
import type {
  EvaluationContext,
  EvaluationResult,
  OrgEvaluationData,
  ResolvedControl,
  ResolvedPolicy,
} from './types.js';

// Ensure evaluators are registered
import '../evaluators/index.js';
import { formatError } from '../utils/debug.js';

export interface PolicyEngineResult {
  /** Issues from active controls — included in compliance reports and fail-threshold. */
  issues: SecurityIssue[];
  /** Issues from controls in 'review' state — collected but excluded from compliance scoring. */
  reviewIssues: SecurityIssue[];
  /**
   * Items tagged by classifier controls (e.g. HH-GH-003 security PRs). These
   * feed dependent controls and statistics but are not findings themselves.
   */
  classifiedItems: SecurityIssue[];
  /**
   * Controls that ran but reported they had no input to assess (e.g. Copilot
   * controls when Copilot data is absent). Compliance reports treat these as
   * not-applicable rather than compliant.
   */
  notAssessedControlIds: string[];
  statistics: {
    controlsEvaluated: number;
    totalIssues: number;
    issuesBySeverity: Record<string, number>;
    executionTimeMs: number;
  };
  policy: ResolvedPolicy;
}

export class PolicyEngine {
  private policy: ResolvedPolicy | null = null;

  /**
   * Load policy from files
   */
  async loadPolicy(profilePath: string): Promise<void> {
    const profile = await loadProfile(profilePath);
    const catalog = await loadCatalogForProfile(profile, profilePath);
    this.policy = resolvePolicy(catalog, profile);
  }

  /**
   * Evaluate using loaded policy
   */
  async evaluate(
    repositories: Repository[],
    pullRequests: PullRequest[],
    workflowRuns: WorkflowRun[],
    orgMembers?: UserProfile[],
    copilot?: CopilotUsageModel,
    orgData: OrgEvaluationData = {}
  ): Promise<PolicyEngineResult> {
    if (!this.policy) {
      throw new Error('Policy not loaded. Call loadPolicy() first.');
    }

    const startTime = Date.now();
    const context: EvaluationContext = {
      repositories,
      pullRequests,
      workflowRuns,
      scope: this.policy.scope,
      classifierResults: new Map(),
      orgMembers,
      copilot,
      sbomOrg: orgData.sbomOrg,
      actionsSupplyChain: orgData.actionsSupplyChain,
    };

    const allIssues: SecurityIssue[] = [];
    const reviewIssues: SecurityIssue[] = [];
    const classifiedItems: SecurityIssue[] = [];
    const evaluationResults: EvaluationResult[] = [];
    const notAssessedControlIds: string[] = [];

    // Execute controls in order (already sorted by resolver)
    for (const control of this.policy.controls) {
      // Disabled controls may still be present in the resolved policy (for
      // example when profile tailoring sets state: 'disabled'), so skip them
      // here rather than evaluating a no-op control.
      if (control.state === 'disabled') {
        continue;
      }

      try {
        const result = await this.evaluateControl(control, context);
        evaluationResults.push(result);

        if (result.metadata?.notAssessed) {
          notAssessedControlIds.push(control.id);
        }

        // Store classifier results for dependent controls
        if (control.evaluator.kind === 'classifier') {
          context.classifierResults?.set(control.id, result.issues);
          classifiedItems.push(...(result.issues as SecurityIssue[]));
        }

        // Collect issues (skip classifiers - they're just data providers)
        if (control.evaluator.kind !== 'classifier') {
          if (control.state === 'review') {
            reviewIssues.push(...(result.issues as SecurityIssue[]));
          } else {
            allIssues.push(...(result.issues as SecurityIssue[]));
          }
        }
      } catch (error) {
        console.error(`Error evaluating control ${control.id}:`, formatError(error));
        throw new EvaluatorError(
          `Failed to evaluate control ${control.id}: ${error instanceof Error ? error.message : 'Unknown error'}`,
          control.id,
          control.evaluator.kind
        );
      }
    }

    // Calculate statistics (active issues only — review issues excluded from scoring)
    const issuesBySeverity: Record<string, number> = {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
    };

    for (const issue of allIssues) {
      issuesBySeverity[issue.severity]++;
    }

    return {
      issues: allIssues,
      reviewIssues,
      classifiedItems,
      notAssessedControlIds,
      statistics: {
        controlsEvaluated: evaluationResults.length,
        totalIssues: allIssues.length,
        issuesBySeverity,
        executionTimeMs: Date.now() - startTime,
      },
      policy: this.policy,
    };
  }

  /**
   * Evaluate a single control
   */
  private async evaluateControl(
    control: ResolvedControl,
    context: EvaluationContext
  ): Promise<EvaluationResult> {
    // Get evaluator
    const evaluator = evaluatorRegistry.get(control.evaluator.detector, control.id);

    // Build parameters map
    const parameters: Record<string, unknown> = {};
    for (const param of control.parameters) {
      parameters[param.id] = param.value;
    }

    // Validate parameters
    evaluator.validateParameters(parameters);

    // Execute evaluation
    return evaluator.evaluate(context, parameters, control.severity);
  }

  /**
   * Get loaded policy
   */
  getPolicy(): ResolvedPolicy | null {
    return this.policy;
  }

  /**
   * The resolved parameter values of a control that will run, so callers can
   * collect data with the same settings the evaluator will use. Undefined when
   * the control is not included.
   */
  getControlParameters(controlId: string): Record<string, unknown> | undefined {
    if (!this.includesControl(controlId)) return undefined;
    const control = this.policy?.controls.find((c) => c.id === controlId);
    return Object.fromEntries((control?.parameters ?? []).map((p) => [p.id, p.value]));
  }

  /**
   * Whether the loaded policy will run a control. Callers use this to skip
   * collecting data that only that control needs. Disabled controls and an
   * unloaded policy both answer false.
   */
  includesControl(controlId: string): boolean {
    return (
      this.policy?.controls.some(
        (control) => control.id === controlId && control.state !== 'disabled'
      ) ?? false
    );
  }
}
