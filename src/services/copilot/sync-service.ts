/**
 * CopilotSyncService — fetches whatever is missing for a scope and date range
 * and writes it to the store.
 *
 * - Daily reports: only days not already `ok` or `suppressed` are fetched.
 * - Seats and org settings: snapshotted once per sync, under today's date,
 *   because the API only shows current state.
 * - Spend: fetched for every day in the range (recent days change as usage
 *   is billed), unless spend is unavailable to the token.
 * - Coding agent PRs: fetched per org for the range.
 *
 * @module services/copilot/sync-service
 */

import type { CopilotScope, ReportKind, SyncDayStatus } from '../../types/copilot.js';
import {
  normaliseScopeDay,
  normaliseUserDay,
  normaliseUserTeam,
  REPORT_KINDS,
} from '../../types/copilot.js';
import { AgentPullRequestFetcher } from './agent-pr-fetcher.js';
import { type CopilotApi, mapWithConcurrency, statusOf } from './api.js';
import { CopilotBillingFetcher } from './billing-fetcher.js';
import { type DateRange, dayRange, toDay } from './dates.js';
import { CopilotMetricsFetcher } from './metrics-fetcher.js';
import { CopilotSeatsFetcher } from './seats-fetcher.js';
import type { CopilotStore } from './store/copilot-store.js';

/** Default per-user retention. Documented default applied by the service. */
export const DEFAULT_RETENTION_DAYS = 400;

export interface SyncOptions {
  range: DateRange;
  includeSpend?: boolean;
  includeAgentPrs?: boolean;
  /** Fetch Copilot budget allocations (org scopes only). Defaults to `true`. */
  includeBudgets?: boolean;
  /**
   * Per-user retention in days; older per-user rows are deleted after sync.
   * Defaults to {@link DEFAULT_RETENTION_DAYS} if omitted. Pass `0` to opt out.
   */
  retentionDays?: number;
  concurrency?: number;
  onProgress?: (message: string) => void;
}

export interface SyncSummary {
  days: Record<ReportKind, Record<SyncDayStatus, number>>;
  seats: number;
  orgsAssessed: string[];
  orgsNotAssessed: string[];
  spendDays: number;
  agentPrs: number;
  budgets: number;
  warnings: string[];
  retentionRemoved: number;
}

function emptyCounts(): Record<SyncDayStatus, number> {
  return { ok: 0, suppressed: 0, unavailable: 0, error: 0 };
}

export class CopilotSyncService {
  private readonly metrics: CopilotMetricsFetcher;
  private readonly seats: CopilotSeatsFetcher;
  private readonly billing: CopilotBillingFetcher;
  private readonly agentPrs: AgentPullRequestFetcher;

  constructor(
    api: CopilotApi,
    private readonly store: CopilotStore,
    private readonly now: () => Date = () => new Date()
  ) {
    this.metrics = new CopilotMetricsFetcher(api);
    this.seats = new CopilotSeatsFetcher(api);
    this.billing = new CopilotBillingFetcher(api);
    this.agentPrs = new AgentPullRequestFetcher(api);
  }

  async sync(scope: CopilotScope, options: SyncOptions): Promise<SyncSummary> {
    const scopeId = this.store.ensureScope(scope);
    const runId = this.store.startSyncRun(scopeId, this.now());
    const progress = options.onProgress ?? (() => {});
    const summary: SyncSummary = {
      days: {
        'scope-1-day': emptyCounts(),
        'users-1-day': emptyCounts(),
        'user-teams-1-day': emptyCounts(),
      },
      seats: 0,
      orgsAssessed: [],
      orgsNotAssessed: [],
      spendDays: 0,
      agentPrs: 0,
      budgets: 0,
      warnings: [],
      retentionRemoved: 0,
    };

    try {
      const days = dayRange(options.range.from, options.range.to);
      for (const kind of REPORT_KINDS) {
        const missing = this.store.missingDays(scopeId, kind, days);
        if (missing.length > 0) progress(`Fetching ${kind} for ${missing.length} day(s)`);
        try {
          await mapWithConcurrency(missing, options.concurrency ?? 4, async (day) => {
            const status = await this.syncReportDay(scope, scopeId, kind, day);
            summary.days[kind][status]++;
          });
        } catch (error) {
          // 401/403 apply to every day: record once and carry on with other data.
          summary.warnings.push(`${kind} not synced: ${describeError(error)}`);
        }
      }

      await this.syncSeatsAndSettings(scope, scopeId, summary, progress);

      if (options.includeSpend !== false) {
        await this.syncSpend(scope, scopeId, days, summary, progress);
      }

      if (options.includeBudgets !== false) {
        await this.syncBudgets(scope, scopeId, summary, progress);
      }

      if (options.includeAgentPrs !== false) {
        await this.syncAgentPrs(scope, scopeId, options.range, summary, progress);
      }

      const retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
      if (retentionDays > 0) {
        summary.retentionRemoved = this.store.applyRetention(retentionDays, toDay(this.now()));
      }

      const anyErrors = Object.values(summary.days).some((c) => c.error > 0);
      this.store.finishSyncRun(runId, anyErrors || summary.warnings.length > 0 ? 'partial' : 'ok');
      return summary;
    } catch (error) {
      this.store.finishSyncRun(
        runId,
        'error',
        error instanceof Error ? error.message.slice(0, 300) : 'Unknown error'
      );
      throw error;
    }
  }

  private async syncReportDay(
    scope: CopilotScope,
    scopeId: number,
    kind: ReportKind,
    day: string
  ): Promise<SyncDayStatus> {
    const result = await this.metrics.fetchDay(scope, kind, day);
    if (result.status === 'ok') {
      let rowCount = 0;
      if (kind === 'scope-1-day') {
        const rows = result.records.map((r) => normaliseScopeDay(r, day));
        this.store.ingestScopeDay(scopeId, day, result.records, rows);
        rowCount = rows.length;
      } else if (kind === 'users-1-day') {
        const rows = result.records.map((r) => normaliseUserDay(r, day)).filter((r) => r !== null);
        this.store.ingestUserDays(scopeId, day, result.records, rows);
        rowCount = rows.length;
      } else {
        const rows = result.records.map((r) => normaliseUserTeam(r, day)).filter((r) => r !== null);
        this.store.ingestUserTeams(scopeId, day, result.records, rows);
        rowCount = rows.length;
      }
      this.store.markDay(scopeId, kind, day, 'ok', {
        rowCount,
        invalidRows: result.invalidRows,
      });
    } else {
      this.store.markDay(scopeId, kind, day, result.status, {
        invalidRows: result.invalidRows,
        error: result.error,
      });
    }
    return result.status;
  }

  private async syncSeatsAndSettings(
    scope: CopilotScope,
    scopeId: number,
    summary: SyncSummary,
    progress: (message: string) => void
  ): Promise<void> {
    const today = toDay(this.now());
    try {
      progress('Fetching seats');
      const seats = await this.seats.fetchSeats(scope);
      this.store.ingestSeats(scopeId, today, seats);
      summary.seats = seats.length;
      const orgs = this.seats.memberOrgs(scope, seats);
      progress(`Fetching Copilot settings for ${orgs.length} org(s)`);
      const settings = await this.seats.fetchOrgSettings(orgs);
      this.store.ingestOrgSettings(scopeId, today, settings.settings);
      summary.orgsAssessed = settings.settings.map((s) => s.orgLogin);
      summary.orgsNotAssessed = settings.notAssessed;
    } catch (error) {
      summary.warnings.push(`Seats not synced: ${describeError(error)}`);
    }
  }

  private async syncSpend(
    scope: CopilotScope,
    scopeId: number,
    days: string[],
    summary: SyncSummary,
    progress: (message: string) => void
  ): Promise<void> {
    try {
      progress(`Fetching spend for ${days.length} day(s)`);
      const items = (
        await mapWithConcurrency(days, 4, (day) => this.billing.fetchDay(scope, day))
      ).flat();
      this.store.ingestSpend(scopeId, days, items);
      summary.spendDays = days.length;
      const priced = items.find((i) => i.quantity > 0 && i.grossAmount > 0);
      if (priced) this.store.setPricePerUnit(scopeId, priced.grossAmount / priced.quantity);
      if (scope.kind === 'enterprise') {
        const centres = await this.billing.fetchCostCentres(scope.enterprise);
        this.store.ingestCostCentres(scopeId, centres);
      }
    } catch (error) {
      summary.warnings.push(`Spend not synced: ${describeError(error)}`);
    }
  }

  private async syncBudgets(
    scope: CopilotScope,
    scopeId: number,
    summary: SyncSummary,
    progress: (message: string) => void
  ): Promise<void> {
    // The budgets endpoint is org-level only. Enterprise scopes have no
    // documented equivalent — skip them silently rather than warn.
    if (scope.kind !== 'org') return;
    try {
      progress('Fetching Copilot budgets');
      const today = toDay(this.now());
      const result = await this.billing.fetchBudgets({
        scopeId,
        scopeKind: 'org',
        org: scope.org,
        day: today,
      });
      this.store.ingestBudgets(
        scopeId,
        today,
        result.raw,
        result.budgets,
        result.userStates,
        this.now()
      );
      summary.budgets = result.budgets.length;
    } catch (error) {
      summary.warnings.push(`Budgets not synced: ${describeError(error)}`);
    }
  }

  private async syncAgentPrs(
    scope: CopilotScope,
    scopeId: number,
    range: DateRange,
    summary: SyncSummary,
    progress: (message: string) => void
  ): Promise<void> {
    // PR search only needs repository access, not Copilot settings or seats —
    // so target orgs come from the scope itself, not `orgsAssessed`. Otherwise
    // a token that cannot read org settings would silently skip assessable PRs.
    const orgs = this.prTargetOrgs(scope, summary);
    if (orgs.length === 0) return;
    progress(`Fetching Copilot coding agent PRs for ${orgs.length} org(s)`);
    for (const org of orgs) {
      // Catch per org so one 403/404 does not stop the rest of the enterprise.
      try {
        const result = await this.agentPrs.fetch(org, range.from, range.to);
        this.store.ingestAgentPrs(scopeId, result.prs);
        summary.agentPrs += result.prs.length;
        if (result.truncated) {
          summary.warnings.push(
            `Coding agent PR search for ${org} hit the 1000-result cap for ${range.from}..${range.to}; some PRs were not assessed`
          );
        }
      } catch (error) {
        summary.warnings.push(`Coding agent PRs not synced for ${org}: ${describeError(error)}`);
      }
    }
  }

  /** PR discovery targets: explicit org, enterprise filter, else orgs seen on seats. */
  private prTargetOrgs(scope: CopilotScope, summary: SyncSummary): string[] {
    if (scope.kind === 'org') return [scope.org];
    if (scope.orgs && scope.orgs.length > 0) return [...scope.orgs];
    // Fall back to orgs we were able to read Copilot data for. For an
    // enterprise with no seat access either, this is empty — nothing to do.
    return summary.orgsAssessed;
  }
}

function describeError(error: unknown): string {
  const status = statusOf(error);
  if (status === 401 || status === 403) return 'the token lacks permission';
  if (status === 404) return 'not available for this account';
  return error instanceof Error
    ? error.message.replace(/https?:\/\/\S+/g, '<url>').slice(0, 200)
    : 'unknown error';
}
