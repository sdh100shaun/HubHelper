export interface PullRequest {
  number: number;
  title: string;
  body?: string;
  url: string;
  author: string;
  merged_by: string | null;
  merged_at: string | null;
  created_at: string;
  repository: string;
  labels: string[];
  is_security_related: boolean;
  files_changed: string[];
  /** Non-author, non-bot users whose latest review approved the PR (undefined if not fetched). */
  approved_by?: string[];
}

export interface Workflow {
  id: number;
  name: string;
  path: string;
  state: 'active' | 'disabled_manually' | 'disabled_inactivity';
  created_at: string;
  updated_at: string;
  url: string;
  badge_url: string;
  is_scheduled: boolean;
}

export interface Repository {
  name: string;
  full_name: string;
  private: boolean;
  actions_enabled: boolean;
  security_enabled: boolean;
  workflows?: Workflow[];
  open_issues_count?: number;
  updated_at?: string;
  /** Archived repositories are read-only: no Actions, workflow runs or new PRs. */
  archived?: boolean;
  /** Last push to any branch; merging a PR always updates this. */
  pushed_at?: string;
  default_branch?: string;
  /**
   * Effective protection on the default branch. Only collected where a control
   * needs it (webhook compliance checks); controls report "not assessed" without it.
   */
  branch_protection?: BranchProtectionSnapshot;
  /** Forked repositories; HH-GH-022 can skip them. */
  fork?: boolean;
  /** `public`, `private` or `internal`, from the organisation listing. */
  visibility?: string;
  /** SBOM evidence. Only collected when HH-GH-022 is in the profile. */
  sbom?: SbomSnapshot;
}

/** Where evidence of an SBOM was found (HH-GH-022). */
export type SbomSource = 'org-ruleset' | 'committed' | 'release-asset' | 'workflow';

/** SBOM format, worked out from the file name or content; `unknown` when it cannot be told. */
export type SbomFormat = 'spdx' | 'cyclonedx' | 'unknown';

export interface SbomEvidence {
  source: SbomSource;
  /** Ruleset ID, file path, release asset name or workflow path. */
  location: string;
  format: SbomFormat;
  /** For `org-ruleset` evidence: the organisation ruleset that requires the workflow. */
  rulesetId?: number;
}

/** SBOM evidence for one repository. */
export interface SbomSnapshot {
  /** Evidence found, in the order the sources were checked. Empty when none was found. */
  evidence: SbomEvidence[];
  /** Whether the dependency graph lists any dependencies; undefined when not checked or unreadable. */
  hasDependencies?: boolean;
  /** Why collection was incomplete (for example a truncated tree); the repository is then not assessed. */
  incomplete?: string;
}

/** An organisation ruleset that requires the SBOM workflow. */
export interface SbomRuleset {
  id: number;
  name: string;
  enforcement: 'active' | 'evaluate' | 'disabled';
  /** `sha` when the ruleset pins the workflow to a commit, `ref` when it follows a branch or tag. */
  pinnedBy: 'sha' | 'ref';
  /** The pinned commit or ref. */
  pin?: string;
  /** Who can bypass the ruleset, as `<actor type>:<actor id>`. */
  bypassActors: string[];
}

/** Organisation-wide SBOM setup (HH-GH-022), collected once per run. */
export interface SbomOrgSnapshot {
  org: string;
  /** Path of the SBOM workflow in `<org>/.github`. */
  workflowPath: string;
  /** ID of `<org>/.github`; undefined when the repository does not exist or cannot be read. */
  orgRepoId?: number;
  orgRepoVisibility?: 'public' | 'private' | 'internal';
  /** Rulesets that require the SBOM workflow. */
  rulesets: SbomRuleset[];
  /** Why the organisation's rulesets could not be read (plan or permission). */
  rulesetsUnavailable?: string;
  /** Problems with the workflow at the ref the rulesets use; empty when it is sound. */
  workflowProblems: string[];
  /** HH-GH-021 gaps on `<org>/.github`'s default branch; empty when protected. */
  orgRepoProtectionGaps: string[];
  /** Why `<org>/.github`'s protection could not be read. */
  orgRepoProtectionUnavailable?: string;
  /** Why `<org>/.github` itself could not be read (other than "not found"); the ruleset source is then not assessed. */
  orgRepoUnavailable?: string;
  /** Actions access level of `<org>/.github` (`none`, `organization`, `enterprise`, `user`). */
  accessLevel?: string;
}

/** What actually protects a branch, merged from classic protection and active rulesets. */
export interface BranchProtectionSnapshot {
  branch: string;
  /** True when any classic rule or active ruleset applies to the branch. */
  protected: boolean;
  /** Highest required approving review count across sources; 0 when PRs are not required. */
  requiredApprovals: number;
  /** True when changes must arrive through a pull request. */
  pullRequestRequired: boolean;
  forcePushesBlocked: boolean;
  deletionsBlocked: boolean;
  /** Where the protection comes from, e.g. `classic` or `ruleset:Protect main`. */
  sources: string[];
}

export interface SecurityIssueDetails {
  /** What within the repository the finding is about, when other details do not say (fingerprint subject). */
  finding_subject?: string;
  pr_number?: number;
  title?: string;
  url?: string;
  author?: string;
  merged_by?: string | null;
  merged_at?: string | null;
  was_self_merged?: boolean;
  approved_by?: string[];
  labels?: string[];
  files_changed?: string[];
  repo_name?: string;
  full_name?: string;
  is_private?: boolean;
  security_enabled?: boolean;
  workflow_name?: string;
  workflow_path?: string;
  workflow_url?: string;
  is_scheduled?: boolean;
  updated_at?: string;
  reason?: string;
  failure_count?: number;
  recent_runs?: Array<{ run_number: number; created_at: string; head_branch: string | null }>;
  run_number?: number;
  run_id?: number;
  head_branch?: string | null;
  head_sha?: string;
  event?: string;
  [key: string]: unknown;
}

/** Issue types raised by the Copilot governance controls (HH-GH-011 to HH-GH-020). */
export type CopilotIssueType =
  | 'copilot-idle-seat'
  | 'copilot-public-code-matching'
  | 'copilot-unapproved-model'
  | 'copilot-unapproved-client'
  | 'copilot-agent-pr-unreviewed'
  | 'copilot-spend-threshold'
  | 'copilot-seat-sprawl'
  | 'copilot-duplicate-seat'
  | 'copilot-org-policy-drift'
  | 'copilot-unallocated-spend';

/** Issue types raised by the SBOM control (HH-GH-022). */
export type SbomIssueType =
  | 'sbom-missing'
  | 'sbom-ruleset-missing'
  | 'sbom-ruleset-not-enforced'
  | 'sbom-ruleset-unpinned'
  | 'sbom-org-workflow-invalid'
  | 'sbom-org-repo-unprotected'
  | 'sbom-org-workflow-inaccessible'
  | 'sbom-not-assessed';

/** The organisation's Actions policy, as HH-GH-023 reads it. */
export interface ActionsPolicySnapshot {
  enabledRepositories?: 'all' | 'none' | 'selected';
  allowedActions?: 'all' | 'local_only' | 'selected';
  /** Undefined when GitHub does not return the setting (older GHES, or no permission). */
  shaPinningRequired?: boolean;
  /** Read only when `allowedActions` is `selected`. */
  selectedActions?: {
    githubOwnedAllowed?: boolean;
    verifiedAllowed?: boolean;
    patternsAllowed: string[];
  };
  /** Why the policy could not be read (HTTP status only). */
  unavailable?: string;
}

/** A check an action in use failed. */
export type ActionRisk =
  | 'vulnerable'
  | 'advisory-version-unknown'
  | 'unreachable-sha'
  | 'unmaintained';

export interface ActionAdvisory {
  ghsaId: string;
  severity?: string;
  summary?: string;
  url?: string;
}

/** Where an action is used: a workflow in a repository, directly or through other actions. */
export interface ActionUse {
  repository: string;
  workflow: string;
  /** The composite action or reusable workflow that pulls it in, when not used directly. */
  via?: string;
}

/** One action at one ref, with where it is used and what HubHelper found. */
export interface ActionUsage {
  /** `owner/repo` or `owner/repo/path`. */
  action: string;
  ref: string;
  /** Release version the ref resolves to, when HubHelper could tell. */
  version?: string;
  usedIn: ActionUse[];
  risks: ActionRisk[];
  advisories: ActionAdvisory[];
  /** Why a check could not be made (HTTP status only). */
  unavailable?: string;
}

/** HH-GH-023 data, collected once per run. */
export interface ActionsSupplyChainSnapshot {
  org: string;
  policy: ActionsPolicySnapshot;
  /** Every action found, risky or not. */
  actions: ActionUsage[];
  workflowsScanned: number;
  /** Actions found beyond the per-run limit, which were not checked. */
  actionsNotChecked: number;
  /** Repositories whose workflows could not be listed or read, with the HTTP status. */
  repositoriesNotScanned: string[];
}

/** HH-GH-023 issue types. */
export type ActionsIssueType =
  | 'actions-policy-unrestricted'
  | 'actions-policy-pinning-not-required'
  | 'actions-policy-verified-creators'
  | 'action-supply-chain-risk';

/** Control ID for each Actions supply-chain issue type. */
export const ACTIONS_ISSUE_CONTROL_IDS: Record<ActionsIssueType, string> = {
  'actions-policy-unrestricted': 'HH-GH-023',
  'actions-policy-pinning-not-required': 'HH-GH-023',
  'actions-policy-verified-creators': 'HH-GH-023',
  'action-supply-chain-risk': 'HH-GH-023',
};

/** Control ID for each SBOM issue type. */
export const SBOM_ISSUE_CONTROL_IDS: Record<SbomIssueType, string> = {
  'sbom-missing': 'HH-GH-022',
  'sbom-ruleset-missing': 'HH-GH-022',
  'sbom-ruleset-not-enforced': 'HH-GH-022',
  'sbom-ruleset-unpinned': 'HH-GH-022',
  'sbom-org-workflow-invalid': 'HH-GH-022',
  'sbom-org-repo-unprotected': 'HH-GH-022',
  'sbom-org-workflow-inaccessible': 'HH-GH-022',
  'sbom-not-assessed': 'HH-GH-022',
};

/** Control ID for each Copilot issue type. */
export const COPILOT_ISSUE_CONTROL_IDS: Record<CopilotIssueType, string> = {
  'copilot-idle-seat': 'HH-GH-011',
  'copilot-public-code-matching': 'HH-GH-012',
  'copilot-unapproved-model': 'HH-GH-013',
  'copilot-unapproved-client': 'HH-GH-014',
  'copilot-agent-pr-unreviewed': 'HH-GH-015',
  'copilot-spend-threshold': 'HH-GH-016',
  'copilot-seat-sprawl': 'HH-GH-017',
  'copilot-duplicate-seat': 'HH-GH-018',
  'copilot-org-policy-drift': 'HH-GH-019',
  'copilot-unallocated-spend': 'HH-GH-020',
};

export interface SecurityIssue {
  type:
    | 'self-merge'
    | 'security-pr'
    | 'disabled-actions'
    | 'unreviewed-security-pr'
    | 'paused-workflow'
    | 'disabled-workflow'
    | 'action_failure'
    | 'repeated_action_failure'
    | 'security-pr-volume'
    | 'contractor-repo-access'
    | 'default-branch-unprotected'
    | SbomIssueType
    | ActionsIssueType
    | CopilotIssueType;
  severity: 'low' | 'medium' | 'high' | 'critical';
  repository: string;
  description: string;
  details: SecurityIssueDetails;
  detected_at: string;
}

export interface OrganizationActivity {
  organization: string;
  repositories: Repository[];
  pull_requests: PullRequest[];
  security_issues: SecurityIssue[];
  analyzed_at: string;
}

export interface AnalysisResult {
  summary: string;
  issues: SecurityIssue[];
  /** Issues from controls in 'review' state — informational only, not scored. */
  reviewIssues?: SecurityIssue[];
  recommendations: string[];
  statistics: {
    total_repos: number;
    total_prs: number;
    self_merges: number;
    security_prs: number;
    repos_with_disabled_actions: number;
    paused_workflows: number;
    disabled_workflows: number;
  };
}

export interface WorkflowRun {
  id: number;
  name: string | null;
  head_branch: string | null;
  head_sha: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion: 'success' | 'failure' | 'cancelled' | 'skipped' | 'timed_out' | null;
  created_at: string;
  updated_at: string;
  repository: string;
  workflow_id: number;
  workflow_name: string;
  run_number: number;
  event: string;
  run_attempt: number;
}

export interface WorkflowJob {
  id: number;
  run_id: number;
  name: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion: 'success' | 'failure' | 'cancelled' | 'skipped' | null;
  started_at: string;
  completed_at: string | null;
  steps: Array<{
    name: string;
    status: string;
    conclusion: string | null;
  }>;
}

// ---------------------------------------------------------------------------
// User-compliance types
// ---------------------------------------------------------------------------

/** GitHub user profile as returned by the Users API */
export interface UserProfile {
  /** GitHub username (login handle) */
  login: string;
  /** Full name set in the user's public profile, or null when absent */
  name: string | null;
  /** Public email set in the user's profile, or null when absent */
  email: string | null;
}

/** Source-of-truth for which email addresses are considered "approved".
 *  Persisted as `.hubhelper/approved-emails.json` inside the designated
 *  repository so that the list can be edited through normal pull-request
 *  workflows. */
export interface ApprovedEmailConfig {
  /** Allowed email-address domains (lower-case, no leading dot).
   *  e.g. ["acme.com", "partner.io"] */
  domains: string[];
  /** Individual addresses that are approved regardless of domain.
   *  Useful for contractors whose domain is not on the allow-list. */
  exactEmails?: string[];
}

/** Every kind of violation that a single user can commit */
export type ComplianceViolationType = 'missing_full_name' | 'missing_approved_email';

/** One user's full compliance record when they are non-compliant */
export interface ComplianceViolation {
  /** GitHub login of the non-compliant user */
  user: string;
  /** Which rules the user broke */
  violations: ComplianceViolationType[];
  /** Snapshot of the relevant profile fields at check time */
  details: {
    name: string | null;
    email: string | null;
  };
}

/** Aggregate result returned by a single compliance scan */
export interface ComplianceResult {
  /** Organisation that was checked */
  organization: string;
  /** Total number of org members examined */
  totalMembers: number;
  /** Members that passed every rule */
  compliantMembers: number;
  /** Members that failed at least one rule, with details */
  nonCompliantMembers: ComplianceViolation[];
  /** ISO-8601 timestamp when the check ran */
  checkedAt: string;
}

// -----------------------------------------------------------------------
// Repository Lists
// -----------------------------------------------------------------------

export interface RepositoryList {
  name: string;
  description: string;
  created: string; // ISO 8601
  updated: string; // ISO 8601
  repositories: string[]; // ["org/repo", ...]
  metadata: {
    owner?: string;
    tags?: string[];
    [key: string]: unknown;
  };
}

export interface RepositoryListStorage {
  lists: Record<string, RepositoryList>;
}

// ---------------------------------------------------------------------------
// Realtime stream types
// ---------------------------------------------------------------------------

export interface GitHubEventActor {
  login: string;
  display_login?: string;
}

export interface GitHubEventRepo {
  id: number;
  name: string;
  url: string;
}

export interface GitHubPullRequestEventPayload {
  action: 'opened' | 'closed' | 'merged' | 'reopened' | 'synchronize';
  number: number;
  pull_request: {
    number: number;
    title: string;
    body: string | null;
    html_url: string;
    user: { login: string };
    merged_by: { login: string } | null;
    merged_at: string | null;
    created_at: string;
    labels: Array<{ name: string }>;
    merged: boolean;
  };
}

export interface GitHubWorkflowRunEventPayload {
  action: 'requested' | 'in_progress' | 'completed';
  workflow_run: {
    id: number;
    name: string | null;
    head_branch: string | null;
    head_sha: string;
    status: string;
    conclusion: string | null;
    created_at: string;
    updated_at: string;
    workflow_id: number;
    run_number: number;
    event: string;
    run_attempt: number;
    html_url: string;
  };
}

export type GitHubEventPayload =
  | GitHubPullRequestEventPayload
  | GitHubWorkflowRunEventPayload
  | Record<string, unknown>;

export interface GitHubEvent {
  id: string;
  type: string;
  actor: GitHubEventActor;
  repo: GitHubEventRepo;
  payload: GitHubEventPayload;
  created_at: string;
  public: boolean;
}

export interface StreamConfig {
  organization: string;
  token: string;
  pollIntervalSeconds: number;
  minSeverity: 'low' | 'medium' | 'high' | 'critical';
  profilePath: string;
  showCompliant: boolean;
  verbose: boolean;
}

export interface StreamEventResult {
  event: GitHubEvent;
  violations: SecurityIssue[];
  timestamp: string;
}

// ---------------------------------------------------------------------------
// Code search
// ---------------------------------------------------------------------------

export interface CodeSearchResult {
  /** Full repo name, e.g. "org/repo" */
  repository: string;
  /** File path within the repo */
  path: string;
  /** Direct URL to the file on GitHub */
  url: string;
  /** Git blob SHA */
  sha: string;
  /** Text fragment surrounding the match (empty when API returns none) */
  snippet: string;
  /** AI-generated explanation, populated after Copilot enrichment */
  explanation?: string;
}

export interface ListReport {
  list: string;
  generated: string;
  summary: {
    totalRepos: number;
    actionsEnabled: number;
    securityEnabled: number;
    totalIssues: number;
    criticalIssues: number;
    highIssues: number;
  };
  repositories: RepositoryReportItem[];
  recommendations: string[];
}

export interface RepositoryReportItem {
  name: string;
  full_name: string;
  url: string;
  actions_enabled: boolean;
  security_enabled: boolean;
  open_issues: number;
  security_issues: number;
  last_activity: string;
}
