/**
 * Default Branch Protection Evaluator (HH-GH-021)
 *
 * Checks the effective protection on each repository's default branch:
 * pull requests with enough approvals, and force pushes and deletion blocked.
 * Repositories without a protection snapshot are skipped; when none has one
 * the control reports "not assessed" rather than compliant.
 *
 * @module evaluators/default-branch-protection-evaluator
 */

import { ParameterValidationError } from '../policy/errors.js';
import { registerEvaluator } from '../policy/evaluator-registry.js';
import type { EvaluationContext, EvaluationResult, Severity } from '../policy/types.js';
import type { BranchProtectionSnapshot, SecurityIssue } from '../types/index.js';
import { BaseEvaluator } from './base-evaluator.js';

@registerEvaluator('default-branch-protection')
export class DefaultBranchProtectionEvaluator extends BaseEvaluator {
  readonly controlId = 'HH-GH-021';
  readonly kind = 'github.repository' as const;

  async evaluate(
    context: EvaluationContext,
    parameters: Record<string, unknown>,
    severity: Severity
  ): Promise<EvaluationResult> {
    const startTime = Date.now();
    const minApprovals = this.getNumberParam(parameters, 'min_approvals', false) ?? 1;
    const requireForcePushBlock =
      this.getBooleanParam(parameters, 'require_force_push_block', false) ?? true;
    const requireDeletionBlock =
      this.getBooleanParam(parameters, 'require_deletion_block', false) ?? true;

    const assessed = context.repositories.filter(
      (repo) => repo.branch_protection !== undefined && !repo.archived
    );
    const issues: SecurityIssue[] = [];

    for (const repo of assessed) {
      const protection = repo.branch_protection as BranchProtectionSnapshot;
      const gaps = branchProtectionGaps(protection, {
        minApprovals,
        requireForcePushBlock,
        requireDeletionBlock,
      });
      if (gaps.length === 0) continue;

      issues.push({
        type: 'default-branch-unprotected',
        severity,
        repository: repo.full_name,
        description: `Default branch "${protection.branch}" of ${repo.full_name}: ${gaps.join('; ')}`,
        details: {
          full_name: repo.full_name,
          branch: protection.branch,
          gaps,
          required_approvals: protection.requiredApprovals,
          protection_sources: protection.sources,
        },
        detected_at: new Date().toISOString(),
      });
    }

    return {
      controlId: this.controlId,
      issues,
      metadata: {
        itemsEvaluated: assessed.length,
        executionTimeMs: Date.now() - startTime,
        notAssessed: assessed.length === 0,
      },
    };
  }

  validateParameters(parameters: Record<string, unknown>): void {
    const minApprovals = this.getNumberParam(parameters, 'min_approvals', false);
    if (minApprovals !== undefined && (minApprovals < 0 || minApprovals > 10)) {
      throw new ParameterValidationError(
        'min_approvals must be between 0 and 10',
        this.controlId,
        'min_approvals'
      );
    }
    this.getBooleanParam(parameters, 'require_force_push_block', false);
    this.getBooleanParam(parameters, 'require_deletion_block', false);
  }
}

export interface BranchProtectionRequirements {
  minApprovals: number;
  requireForcePushBlock: boolean;
  requireDeletionBlock: boolean;
}

/** HH-GH-021's default requirements, also used for `<org>/.github` by HH-GH-023. */
export const DEFAULT_BRANCH_PROTECTION_REQUIREMENTS: BranchProtectionRequirements = {
  minApprovals: 1,
  requireForcePushBlock: true,
  requireDeletionBlock: true,
};

/** What a branch's protection is missing against the requirements; empty when it meets them. */
export function branchProtectionGaps(
  protection: BranchProtectionSnapshot,
  requirements: BranchProtectionRequirements
): string[] {
  const { minApprovals, requireForcePushBlock, requireDeletionBlock } = requirements;
  if (!protection.protected) return ['not protected'];

  const gaps: string[] = [];
  if (minApprovals > 0 && !protection.pullRequestRequired) {
    gaps.push('pull requests are not required');
  } else if (protection.requiredApprovals < minApprovals) {
    gaps.push(`requires ${protection.requiredApprovals} approval(s), policy needs ${minApprovals}`);
  }
  if (requireForcePushBlock && !protection.forcePushesBlocked) gaps.push('force pushes allowed');
  if (requireDeletionBlock && !protection.deletionsBlocked) gaps.push('deletion allowed');
  return gaps;
}
