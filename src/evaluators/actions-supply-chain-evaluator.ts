/**
 * Actions Supply-Chain Evaluator (HH-GH-023)
 *
 * Checks that the organisation's Actions policy restricts which actions may
 * run and requires SHA pinning, and that the actions in use are free of known
 * advisories, come from their own repository, and are maintained.
 *
 * It does not keep its own allow-list or pinning check: the Actions policy
 * already enforces both, so HubHelper checks the policy's configuration.
 *
 * Policy findings are reported against the organisation. Each risky action
 * gives one finding per repository that uses it, directly or through a
 * composite action or reusable workflow.
 *
 * @module evaluators/actions-supply-chain-evaluator
 */

import { ParameterValidationError } from '../policy/errors.js';
import { registerEvaluator } from '../policy/evaluator-registry.js';
import type { EvaluationContext, EvaluationResult, Severity } from '../policy/types.js';
import {
  type ActionsSettings,
  MAX_DEPTH,
  MIN_DEPTH,
  readActionsSettings,
} from '../services/actions/actions-settings.js';
import type {
  ActionsIssueType,
  ActionsSupplyChainSnapshot,
  ActionUsage,
  SecurityIssue,
} from '../types/index.js';
import { BaseEvaluator } from './base-evaluator.js';

const RISK_TEXT: Record<string, string> = {
  vulnerable: 'has known advisories for the version in use',
  'advisory-version-unknown':
    'has advisories, and HubHelper could not tell which version is in use',
  'unreachable-sha': "is pinned to a commit that is not in the action's own repository",
  unmaintained: 'comes from an archived or disabled repository',
};

const SEVERITY_ORDER: Severity[] = ['low', 'medium', 'high', 'critical'];

function atLeast(severity: Severity, floor: Severity): Severity {
  return SEVERITY_ORDER.indexOf(severity) >= SEVERITY_ORDER.indexOf(floor) ? severity : floor;
}

@registerEvaluator('actions-supply-chain')
export class ActionsSupplyChainEvaluator extends BaseEvaluator {
  readonly controlId = 'HH-GH-023';
  readonly kind = 'github.workflow' as const;

  async evaluate(
    context: EvaluationContext,
    parameters: Record<string, unknown>,
    severity: Severity
  ): Promise<EvaluationResult> {
    const startTime = Date.now();
    const snapshot = context.actionsSupplyChain;
    if (!snapshot) {
      return {
        controlId: this.controlId,
        issues: [],
        metadata: { itemsEvaluated: 0, executionTimeMs: 0, notAssessed: true },
      };
    }

    const settings = readActionsSettings(parameters);
    const issues = [
      ...this.policyIssues(snapshot, settings, severity),
      ...snapshot.actions.flatMap((usage) => this.actionIssues(usage, severity)),
    ];

    return {
      controlId: this.controlId,
      issues,
      metadata: {
        itemsEvaluated: snapshot.actions.length,
        executionTimeMs: Date.now() - startTime,
        notAssessed: snapshot.policy.unavailable !== undefined && snapshot.workflowsScanned === 0,
      },
    };
  }

  validateParameters(parameters: Record<string, unknown>): void {
    this.getBooleanParam(parameters, 'require_restricted_actions', false);
    this.getBooleanParam(parameters, 'require_sha_pinning_policy', false);
    this.getBooleanParam(parameters, 'forbid_verified_creators_wildcard', false);
    this.getBooleanParam(parameters, 'scan_repository_workflows', false);
    const depth = this.getNumberParam(parameters, 'max_depth', false);
    if (
      depth !== undefined &&
      (!Number.isInteger(depth) || depth < MIN_DEPTH || depth > MAX_DEPTH)
    ) {
      throw new ParameterValidationError(
        `max_depth must be a whole number from ${MIN_DEPTH} to ${MAX_DEPTH}`,
        this.controlId,
        'max_depth'
      );
    }
  }

  private policyIssues(
    snapshot: ActionsSupplyChainSnapshot,
    settings: ActionsSettings,
    severity: Severity
  ): SecurityIssue[] {
    const { policy, org } = snapshot;
    // Where Actions is off for the whole organisation, no action can run.
    if (policy.enabledRepositories === 'none') return [];

    const issues: SecurityIssue[] = [];
    if (settings.requireRestrictedActions && policy.allowedActions === 'all') {
      issues.push(
        this.issue('actions-policy-unrestricted', severity, org, {
          description: `The Actions policy in ${org} allows any action or reusable workflow to run`,
          allowed_actions: policy.allowedActions,
        })
      );
    }
    // Undefined means GitHub did not return the setting: not assessed, so no finding.
    if (settings.requireShaPinningPolicy && policy.shaPinningRequired === false) {
      issues.push(
        this.issue('actions-policy-pinning-not-required', severity, org, {
          description: `The Actions policy in ${org} does not require actions to be pinned to a full commit SHA`,
          sha_pinning_required: false,
        })
      );
    }
    if (
      settings.forbidVerifiedCreators &&
      policy.allowedActions === 'selected' &&
      policy.selectedActions?.verifiedAllowed === true
    ) {
      issues.push(
        this.issue('actions-policy-verified-creators', severity, org, {
          description: `The Actions policy in ${org} allows every action from Marketplace verified creators`,
          verified_allowed: true,
          patterns_allowed: policy.selectedActions.patternsAllowed,
        })
      );
    }
    return issues;
  }

  private actionIssues(usage: ActionUsage, severity: Severity): SecurityIssue[] {
    if (usage.risks.length === 0) return [];
    // Raised only for a serious advisory, so a low-severity one does not page anyone.
    const serious = usage.advisories.some(
      (advisory) => advisory.severity === 'high' || advisory.severity === 'critical'
    );
    const issueSeverity =
      usage.risks.includes('vulnerable') && serious ? atLeast(severity, 'high') : severity;
    const action = `${usage.action}@${usage.ref}`;
    const reasons = usage.risks.map((risk) => RISK_TEXT[risk]).join('; ');

    const byRepository = new Map<string, ActionUsage['usedIn']>();
    for (const use of usage.usedIn) {
      byRepository.set(use.repository, [...(byRepository.get(use.repository) ?? []), use]);
    }

    return [...byRepository.entries()].map(([repository, uses]) =>
      this.issue('action-supply-chain-risk', issueSeverity, repository, {
        description: `${repository} uses ${action}, which ${reasons}`,
        // One finding per action and ref, so each has its own fingerprint.
        finding_subject: `action:${action}`,
        action: usage.action,
        ref: usage.ref,
        version: usage.version,
        risks: usage.risks,
        advisories: usage.advisories,
        workflows: [...new Set(uses.map((use) => use.workflow))],
        via: [...new Set(uses.map((use) => use.via).filter((via) => via !== undefined))],
      })
    );
  }

  private issue(
    type: ActionsIssueType,
    severity: Severity,
    repository: string,
    details: { description: string } & Record<string, unknown>
  ): SecurityIssue {
    const { description, ...rest } = details;
    return {
      type,
      severity,
      repository,
      description,
      details: { finding_subject: `policy:${type}`, ...rest },
      detected_at: new Date().toISOString(),
    };
  }
}
