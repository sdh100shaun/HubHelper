/**
 * Finds pull requests opened by the Copilot coding agent and records whether
 * each merged one had an approving review from a human.
 *
 * The agent opens PRs as the `copilot-swe-agent` GitHub App. The search
 * qualifier is a constant so it can be updated in one place if GitHub
 * changes the app.
 *
 * @module services/copilot/agent-pr-fetcher
 */

import type { AgentPullRequest, RawRecord } from '../../types/copilot.js';
import { type CopilotApi, mapWithConcurrency } from './api.js';

export const CODING_AGENT_AUTHOR = 'app/copilot-swe-agent';
const PER_PAGE = 100;
/** The search API returns at most 1,000 results per query. */
const MAX_PAGES = 10;
/** Reviews are paged independently; this cap stops an unbounded loop. */
const MAX_REVIEW_PAGES = 20;

function isBot(login: string, type?: unknown): boolean {
  return type === 'Bot' || login.endsWith('[bot]') || login.toLowerCase() === 'copilot';
}

export interface AgentPullRequestResult {
  prs: AgentPullRequest[];
  /**
   * True when the search hit GitHub's 1,000-result cap. The caller should
   * surface this as a warning rather than silently treating the result as
   * complete.
   */
  truncated: boolean;
}

export class AgentPullRequestFetcher {
  constructor(private readonly api: CopilotApi) {}

  async fetch(org: string, from: string, to: string): Promise<AgentPullRequestResult> {
    const q = `org:${org} is:pr author:${CODING_AGENT_AUTHOR} created:${from}..${to}`;
    const found: RawRecord[] = [];
    let truncated = false;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const response = await this.api.request<{ items?: RawRecord[] }>('GET /search/issues', {
        q,
        per_page: PER_PAGE,
        page,
      });
      const items = Array.isArray(response.data?.items) ? response.data.items : [];
      found.push(...items);
      if (items.length < PER_PAGE) break;
      if (page === MAX_PAGES) truncated = true;
    }
    const prs = await mapWithConcurrency(found, 4, (item) => this.toAgentPr(org, item));
    return { prs, truncated };
  }

  private async toAgentPr(org: string, item: RawRecord): Promise<AgentPullRequest> {
    const repoUrl = typeof item.repository_url === 'string' ? item.repository_url : '';
    const repo = repoUrl.split('/').slice(-2).join('/');
    const number = Number(item.number);
    const prInfo = (item.pull_request ?? {}) as RawRecord;
    const mergedAt = typeof prInfo.merged_at === 'string' ? prInfo.merged_at : undefined;
    const assignees = Array.isArray(item.assignees) ? (item.assignees as RawRecord[]) : [];
    const requestedBy = assignees
      .map((a) => ({ login: String(a.login ?? ''), type: a.type }))
      .find((a) => a.login && !isBot(a.login, a.type))?.login;

    let reviewers: string[] = [];
    let humanApproved = false;
    if (mergedAt && repo.includes('/')) {
      const [owner, name] = repo.split('/');
      const reviews = await this.fetchReviews(owner, name, number);
      const humans = reviews
        .map((r) => {
          const user = (r.user ?? {}) as RawRecord;
          return {
            login: String(user.login ?? ''),
            type: user.type,
            state: r.state,
            submittedAt: typeof r.submitted_at === 'string' ? r.submitted_at : undefined,
          };
        })
        .filter((r) => r.login && !isBot(r.login, r.type));
      reviewers = [...new Set(humans.map((r) => r.login))];
      // Only approvals submitted at or before the merge count. A retrospective
      // review cannot satisfy a policy that fired at merge time.
      humanApproved = humans.some(
        (r) => r.state === 'APPROVED' && (!r.submittedAt || !mergedAt || r.submittedAt <= mergedAt)
      );
    }

    return {
      repo,
      number,
      orgLogin: org,
      title: String(item.title ?? ''),
      url: String(item.html_url ?? ''),
      requestedBy,
      openedAt: String(item.created_at ?? ''),
      mergedAt,
      humanApproved,
      reviewers,
    };
  }

  /** Walk every review page; without this the first-page cap could hide a later approval. */
  private async fetchReviews(
    owner: string,
    repo: string,
    pull_number: number
  ): Promise<RawRecord[]> {
    const reviews: RawRecord[] = [];
    for (let page = 1; page <= MAX_REVIEW_PAGES; page++) {
      const response = await this.api.request<RawRecord[]>(
        'GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews',
        { owner, repo, pull_number, per_page: PER_PAGE, page }
      );
      const batch = Array.isArray(response.data) ? response.data : [];
      reviews.push(...batch);
      if (batch.length < PER_PAGE) break;
    }
    return reviews;
  }
}
