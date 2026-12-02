/**
 * Fetches Copilot spend: AI credits (usage-based billing) or premium requests
 * (legacy), plus enterprise cost centres.
 *
 * @module services/copilot/billing-fetcher
 */

import type {
  BillingModel,
  CopilotBudget,
  CopilotBudgetsResult,
  CopilotBudgetUserState,
  CopilotScope,
  CopilotSpendItem,
  CostCentre,
  RawRecord,
} from '../../types/copilot.js';
import {
  normaliseBudget,
  normaliseBudgetUserState,
  normaliseSpendItem,
} from '../../types/copilot.js';
import { type CopilotApi, statusOf } from './api.js';
import { billingUsagePath, budgetsPath, costCentresPath } from './scope.js';

const BUDGET_PER_PAGE = 100;
const MAX_BUDGET_PAGES = 100;

function routeModel(model: BillingModel): 'ai_credit' | 'premium_request' {
  return model === 'ai-credits' ? 'ai_credit' : 'premium_request';
}

function dayParams(day: string): Record<string, number> {
  return {
    year: Number(day.slice(0, 4)),
    month: Number(day.slice(5, 7)),
    day: Number(day.slice(8, 10)),
  };
}

export class CopilotBillingFetcher {
  private detected: BillingModel | null = null;

  constructor(
    private readonly api: CopilotApi,
    private readonly override?: BillingModel
  ) {}

  /**
   * Work out which billing model applies. AI credits are tried first; a 404
   * there means the account is still on premium requests.
   */
  async detectBillingModel(scope: CopilotScope, day: string): Promise<BillingModel> {
    if (this.override) return this.override;
    if (this.detected) return this.detected;
    try {
      await this.api.request(billingUsagePath(scope, 'ai_credit'), dayParams(day));
      this.detected = 'ai-credits';
    } catch (error) {
      const status = statusOf(error);
      if (status !== 404 && status !== 410) throw error;
      this.detected = 'premium-requests';
    }
    return this.detected;
  }

  /** Spend for one day, broken down by model and product. */
  async fetchDay(scope: CopilotScope, day: string): Promise<CopilotSpendItem[]> {
    const model = await this.detectBillingModel(scope, day);
    const response = await this.api.request<{ usageItems?: RawRecord[] }>(
      billingUsagePath(scope, routeModel(model)),
      dayParams(day)
    );
    const items = Array.isArray(response.data?.usageItems) ? response.data.usageItems : [];
    const orgLogin = scope.kind === 'org' ? scope.org : undefined;
    return items
      .filter((item) => !item.product || String(item.product).toLowerCase().includes('copilot'))
      .map((item) => normaliseSpendItem(item, { day, orgLogin }));
  }

  /**
   * Per-user Copilot budget allocations for an organisation.
   *
   * GitHub documents the list endpoint but no dedicated user-states sub-path at
   * the org level; per-user state is exposed either as `budget_scope: 'user'`
   * rows in the main list, or by refetching with `?user=<login>`. We take the
   * first form and surface it as `userStates`, which matches what downstream
   * evaluators want without fabricating an undocumented endpoint.
   *
   * @param options.scopeId Unused by the fetcher itself but kept in the
   *   signature so callers can thread the store's scope id through unchanged.
   */
  async fetchBudgets(options: {
    scopeId: number;
    scopeKind: 'org';
    org: string;
    day: string;
  }): Promise<CopilotBudgetsResult> {
    const budgets: CopilotBudget[] = [];
    const raw: RawRecord[] = [];
    const seen = new Set<string>();
    for (let page = 1; page <= MAX_BUDGET_PAGES; page++) {
      const response = await this.api.request<{
        budgets?: RawRecord[];
        has_next_page?: boolean;
      }>(budgetsPath(options.org), { per_page: BUDGET_PER_PAGE, page });
      const batch = Array.isArray(response.data?.budgets) ? response.data.budgets : [];
      for (const record of batch) {
        raw.push(record);
        const budget = normaliseBudget(record);
        if (!budget || seen.has(budget.id)) continue;
        seen.add(budget.id);
        budgets.push(budget);
      }
      const more = response.data?.has_next_page === true ? true : batch.length >= BUDGET_PER_PAGE;
      if (!more) break;
    }
    const userStates: CopilotBudgetUserState[] = [];
    for (const budget of budgets) {
      const state = normaliseBudgetUserState(budget, options.day);
      if (state) userStates.push(state);
    }
    return { budgets, userStates, raw };
  }

  /** Enterprise cost centres and their user and organisation members. */
  async fetchCostCentres(enterprise: string): Promise<CostCentre[]> {
    const response = await this.api.request<{ costCenters?: RawRecord[] }>(
      costCentresPath(enterprise),
      { state: 'active' }
    );
    const centres = Array.isArray(response.data?.costCenters) ? response.data.costCenters : [];
    return centres
      .map((c): CostCentre | null => {
        const id = typeof c.id === 'string' ? c.id : undefined;
        if (!id) return null;
        const resources = Array.isArray(c.resources) ? (c.resources as RawRecord[]) : [];
        const names = (type: string) =>
          resources
            .filter((r) => String(r.type).toLowerCase() === type && typeof r.name === 'string')
            .map((r) => r.name as string);
        return {
          id,
          name: typeof c.name === 'string' ? c.name : id,
          users: names('user'),
          orgs: names('org'),
        };
      })
      .filter((c): c is CostCentre => c !== null);
  }
}
