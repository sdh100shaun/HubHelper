/**
 * Self-Merge Evaluator (HH-GH-001)
 *
 * Detects pull requests that were merged by their author.
 * Uses security PR classifier (HH-GH-003) to apply conditional severity.
 * PRs approved by someone other than the author are not flagged unless
 * `ignore_externally_approved` is set to false.
 *
 * @module evaluators/self-merge-evaluator
 */

import { registerEvaluator } from '../policy/evaluator-registry.js';
import type { EvaluationContext, EvaluationResult, Severity } from '../policy/types.js';
import type { SecurityIssue } from '../types/index.js';
import {
  hasConfirmedNoExternalApproval,
  isSelfMerged,
  pullRequestKey,
} from '../utils/security-utils.js';
import { BaseEvaluator } from './base-evaluator.js';

/**
 * Evaluator for self-merged pull requests
 */
@registerEvaluator('self-merge')
export class SelfMergeEvaluator extends BaseEvaluator {
  readonly controlId = 'HH-GH-001';
  readonly kind = 'github.pull-request' as const;

  async evaluate(
    context: EvaluationContext,
    parameters: Record<string, unknown>,
    severity: Severity
  ): Promise<EvaluationResult> {
    const startTime = Date.now();

    // Extract parameters
    const severityIfSecurity =
      this.getSeverityParam(parameters, 'severity_if_security', false) || 'high';
    const severityDefault =
      this.getSeverityParam(parameters, 'severity_default', false) || severity;
    const ignoreApproved =
      this.getBooleanParam(parameters, 'ignore_externally_approved', false) ?? true;

    // Get classifier results (if available)
    const classifierResults = context.classifierResults?.get('HH-GH-003');
    const securityPRs = this.collectSecurityPRKeys(classifierResults);

    // Detect self-merged PRs
    const issues: SecurityIssue[] = [];

    for (const pr of context.pullRequests) {
      if (!isSelfMerged(pr)) continue;
      if (ignoreApproved && !hasConfirmedNoExternalApproval(pr)) continue;

      const isSecurityRelated = securityPRs.has(pullRequestKey(pr.repository, pr.number));
      const issueSeverity = isSecurityRelated ? severityIfSecurity : severityDefault;

      issues.push({
        type: 'self-merge',
        severity: issueSeverity,
        repository: pr.repository,
        description: isSecurityRelated
          ? `Security-related PR #${pr.number} was self-merged by ${pr.author}`
          : `PR #${pr.number} was self-merged by ${pr.author}`,
        details: {
          pr_number: pr.number,
          title: pr.title,
          url: pr.url,
          author: pr.author,
          merged_by: pr.merged_by,
          merged_at: pr.merged_at,
          was_self_merged: true,
          labels: pr.labels,
          files_changed: pr.files_changed,
          is_security_related: isSecurityRelated,
          approved_by: pr.approved_by,
        },
        detected_at: new Date().toISOString(),
      });
    }

    return {
      controlId: this.controlId,
      issues,
      metadata: {
        itemsEvaluated: context.pullRequests.length,
        executionTimeMs: Date.now() - startTime,
      },
    };
  }

  validateParameters(parameters: Record<string, unknown>): void {
    // Validate severity parameters if provided
    const severityIfSecurity = parameters.severity_if_security;
    const severityDefault = parameters.severity_default;

    if (severityIfSecurity !== undefined) {
      this.getSeverityParam(parameters, 'severity_if_security', false);
    }

    if (severityDefault !== undefined) {
      this.getSeverityParam(parameters, 'severity_default', false);
    }

    this.getBooleanParam(parameters, 'ignore_externally_approved', false);
  }
}
