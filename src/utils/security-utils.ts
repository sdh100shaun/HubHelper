const SECURITY_KEYWORDS = [
  'security',
  'vulnerability',
  'cve',
  'xss',
  'sql injection',
  'csrf',
  'auth',
  'authentication',
  'authorization',
  'encrypt',
  'secret',
  'token',
  'credential',
  'dependabot',
  'snyk',
  'password',
  'privilege',
  'permission',
];

const SECURITY_LABELS = ['security', 'vulnerability', 'dependabot'];
const SECURITY_FILES = ['.github/workflows/', 'security.md', 'Dockerfile', '.env'];

export function isSecurityRelated(
  title: string,
  body: string,
  labels: string[],
  files: string[]
): boolean {
  const text = `${title} ${body}`.toLowerCase();
  const hasKeyword = SECURITY_KEYWORDS.some((keyword) => text.includes(keyword));
  const hasLabel = labels.some((label) =>
    SECURITY_LABELS.some((sl) => label.toLowerCase().includes(sl))
  );
  const hasSecurityFile = files.some((file) => SECURITY_FILES.some((sf) => file.includes(sf)));

  return hasKeyword || hasLabel || hasSecurityFile;
}

/** Minimal review shape returned by `GET /repos/{owner}/{repo}/pulls/{n}/reviews`. */
export interface PullRequestReview {
  state: string;
  user?: { login?: string; type?: string } | null;
  submitted_at?: string | null;
}

const BINDING_REVIEW_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);

/**
 * Users other than the author (and bots) whose most recent binding review is an approval.
 * Reviews must be in chronological order, as the GitHub API returns them; comments do not
 * supersede an earlier approval, but a later change request or dismissal does.
 */
export function getExternalApprovers(reviews: PullRequestReview[], author: string): string[] {
  const latestState = new Map<string, string>();

  for (const review of reviews) {
    const login = review.user?.login;
    if (!login || login === author) continue;
    if (review.user?.type === 'Bot' || login.endsWith('[bot]')) continue;
    if (!BINDING_REVIEW_STATES.has(review.state)) continue;
    latestState.set(login, review.state);
  }

  return [...latestState].filter(([, state]) => state === 'APPROVED').map(([login]) => login);
}

/** True when the PR was merged by its own author. */
export function isSelfMerged(pr: { author: string; merged_by: string | null }): boolean {
  return pr.merged_by !== null && pr.author === pr.merged_by;
}

/** True when someone other than the author approved the PR. */
export function hasExternalApproval(pr: { approved_by?: string[] }): boolean {
  return (pr.approved_by?.length ?? 0) > 0;
}

/** True only when review data is available and confirms no external approval. */
export function hasConfirmedNoExternalApproval(pr: { approved_by?: string[] }): boolean {
  return pr.approved_by !== undefined && pr.approved_by.length === 0;
}

/** Key that identifies a PR across repositories (PR numbers are only unique per repo). */
export function pullRequestKey(repository: string, prNumber: number): string {
  return `${repository}#${prNumber}`;
}
