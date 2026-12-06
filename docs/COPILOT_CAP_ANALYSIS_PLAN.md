# Copilot Monthly Cap Analysis — Feature Plan

## Context

The one-off cap analysis in `reports/2026-12-06/cap-analysis.md` showed that `user_day_metrics.ai_credits_used` carries a strong signal for monthly cap exhaustion: a user hits a round-number ceiling (4,500 / 8,000 / 10,000 credits for the observed tiers), premium-credit consumption flat-lines, and reportable activity drops sharply for the rest of the month. For dvsa, ten users hit the plan-default $45 cap in November 2026, five with twelve or more days of the month still ahead.

Today, surfacing that pattern requires hand-written SQL. This plan makes cap-hit detection a first-class property of `CopilotUsageModel`, persists detected events in the SQLite store so they survive across runs and can be alerted on, and renders them in every reporter. It is designed so a scheduled sync (`/schedule hubhelper copilot sync`) or future `watch --copilot` loop picks up new cap-hits automatically without any further code change.

## Non-goals

- **Not** fetching dollar spend per user (GitHub reports credits, not per-user dollars, on Business plans — `spend_day.user_login` is NULL by design). Credits are converted to dollars at display time using `pricePerUnit` from the AI credits usage endpoint.
- **Not** predicting future cap hits. The feature detects already-happened events and rations in-progress.
- **Not** importing GitHub-side budgets if the org hasn't configured any. `/organizations/{org}/settings/billing/budgets` returns an empty list for dvsa; the plan-default cap is a GitHub-side enforcement that isn't exposed as a budget object. If a user sets up explicit budgets later, the existing `budgets` and `budget_user_states` ingestion already handles them.

## Design

### Detection algorithm

For every (scope, user, month) tuple, operate on the time series of `ai_credits_used` from `user_day_metrics`:

1. Compute daily cumulative credits within the month.
2. Let `final_total = max(cum)` for the month.
3. **Flat-line detection**: find the earliest day where `cum` reaches a value within `ε` (default 50 credits) of `final_total`, AND the daily credits are zero for every subsequent day within the month. That day is the cap-hit day.
4. Classify the result:
   - `capped` — flat-lined with ≥ 3 days of the month remaining after the hit day.
   - `month-end-hit` — reached `final_total` within 3 days of month-end; cannot distinguish cap exhaustion from normal usage pattern.
   - `rationed` — reached ≥ 90% of `final_total` at least 7 days before `final_total` is reached, without going flat. Signals approach-and-slow behaviour.
   - `unconstrained` — monotonic increase through month-end with no 90% / 99% gap.
5. **Observed cap**: `final_total` rounded to the nearest 500 if `|final_total − rounded| < 50`, else `final_total`. Pure number; no hard-coded tiers. Grouping users by observed cap in reports reveals plan tiers empirically.
6. **Activity delta** (for `capped` and `month-end-hit`): mean of `interactions` on days where `day < hit_day AND interactions > 0`, versus mean on days where `day > hit_day` (zero-activity days counted as zero). Expressed as absolute values and a percentage drop.

The algorithm is a pure function: input is a per-user-per-month daily series, output is a `CapHit` record. Deterministic, easily unit-tested, and safe to re-run idempotently.

### Data model additions

Extend `CopilotUsageModel`:

```ts
interface CapHit {
  login: string;
  month: string;              // 'YYYY-MM'
  observedCap: number;        // credits
  observedCapDollars: number; // observedCap * pricePerUnit
  finalTotal: number;
  hitDay: string | null;      // 'YYYY-MM-DD' | null (only null for 'unconstrained')
  daysLeftInMonth: number;    // integer; 0 for month-end
  classification: 'capped' | 'month-end-hit' | 'rationed' | 'unconstrained';
  interactionsBefore: number; // mean per active day
  interactionsAfter: number;  // mean per day (zero-days counted)
  interactionsDropPct: number | null;
  reportDaysAfterHit: number; // how many user-day rows exist with day > hit_day
}

interface CopilotUsageModel {
  // ...existing fields
  capHits: CapHit[];
  capTiers: Array<{ observedCap: number; observedCapDollars: number; users: string[] }>;
}
```

### Persistence

A new table, migrated as `0002_cap_events.sql`:

```sql
CREATE TABLE cap_events (
  scope_id INTEGER NOT NULL REFERENCES scopes(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month TEXT NOT NULL,                     -- 'YYYY-MM'
  observed_cap REAL NOT NULL,
  final_total REAL NOT NULL,
  hit_day TEXT,                            -- NULL for 'unconstrained'
  days_left_in_month INTEGER NOT NULL,
  classification TEXT NOT NULL CHECK (classification IN ('capped','month-end-hit','rationed','unconstrained')),
  interactions_before REAL NOT NULL DEFAULT 0,
  interactions_after REAL NOT NULL DEFAULT 0,
  interactions_drop_pct REAL,
  report_days_after_hit INTEGER NOT NULL DEFAULT 0,
  detected_at TEXT NOT NULL,
  PRIMARY KEY (scope_id, user_id, month)
);
CREATE INDEX idx_cap_events_month ON cap_events (scope_id, month);
CREATE INDEX idx_cap_events_classification ON cap_events (scope_id, classification, month);
```

Why persist (not just compute at report time): the detection is cheap, but persisting unlocks three things — change detection (a new cap-hit since last run is `INSERT OR IGNORE` plus a `changes()` check), stable fingerprints for the `findings` table so the same cap-hit isn't surfaced twice, and historical queries (e.g. "who has been capped for 3 months running") without recomputing.

### Policy control

Add `HH-GH-022` under `kind: github.copilot` in `policies/catalog.yaml`:

```yaml
- id: HH-GH-022
  statement: A seat hit its monthly Copilot credit cap with meaningful month remaining.
  family: copilot-spend
  evaluator:
    kind: github.copilot
    detector: copilot-cap-exhaustion
    parameters:
      - name: min-days-left
        type: number
        required: false
        default: 3
      - name: lookback-months
        type: number
        required: false
        default: 2
  default-severity: medium
  mappings:
    NIST-800-53: [AC-2(3), SA-9]
```

Evaluator at `src/evaluators/copilot/cap-exhaustion-evaluator.ts`, registered with `@registerEvaluator('copilot-cap-exhaustion')`. It queries `cap_events` for the configured lookback window and emits one finding per `capped` cap-hit with a stable fingerprint `cap:{scope}:{login}:{month}`.

Include in `policies/copilot.yaml` under the `include` list; keep out of `default.yaml` and `strict.yaml` by default (the plan's existing scheme — only the always-applicable HH-GH-011/012/015 are in the main profiles).

### Integration points

1. **Aggregator** (`usage-aggregator.ts`): after building the existing user-level views, call a new `computeCapHits(userDailyMetrics, pricePerUnit)` and attach the result to `CopilotUsageModel`.
2. **Store ingestion**: when `computeCapHits` is called from a sync path, also `INSERT OR REPLACE` into `cap_events`. From report-only paths (`copilot report --offline`), read `cap_events` back instead of recomputing; recompute only when it's empty for the window.
3. **Price per unit**: extend the billing fetcher to extract `pricePerUnit` per model from the `ai_credit/usage` response and store the most recent value on `scopes` (new nullable column `price_per_unit_cents`). Falls back to 1 ¢ / credit if unknown.
4. **Console reporter** (`copilot-console-reporter.ts`): a compact section, "Monthly cap exhaustion", listing capped users with their hit day and interaction drop. Also a one-line summary in the headline.
5. **HTML reporter** (`copilot-html-reporter.ts`): a new section between "Spend" and "Copilot coding agent":
   - A horizontal-bar chart of observed caps grouped by tier (shows plan distribution).
   - A sortable table of cap-hits for the window, filterable by month and classification.
   - For each `capped` row, a mini-sparkline of daily credits for that user-month, highlighting the hit day.
6. **User profile page** (`user-profile.ts` + the HTML drill-down): a "Cap history" card showing every month's classification and the observed cap. Users with a `rationed` classification get an enablement nudge ("approaching cap on day X") in the narrative.
7. **Insights service** (`insights-service.ts`): new `defineTool`-registered tools so `copilot ask` can answer questions like "who hit the cap last month?" and "has anyone been capped for three months running?":
   - `list_cap_hits(month | lookback, classification?)`
   - `get_cap_history(login)`
8. **CLI** (`src/cli/copilot-command.ts`): one new sub-command for ad-hoc lookup:
   ```
   hubhelper copilot caps --org <org> [--month YYYY-MM] [--lookback 3]
                         [--classification capped|rationed|all] [--format console|md|csv|json]
                         --reason "<text>" [--reason-code <code>]
   ```
   Requires a reason because the output names individuals.

### Automation hooks (the "auto later" part)

1. **Scheduled sync**: `/schedule hubhelper copilot sync --org dvsa` already covers data refresh. `copilot sync` becomes responsible for also running `computeCapHits` and upserting `cap_events`, so every scheduled run has fresh cap events available locally. No extra scheduling needed.
2. **Policy evaluation**: once `HH-GH-022` is registered, any command that evaluates policies (`copilot report`, `watch --copilot`) picks it up. In the existing `policy/engine.ts` flow it needs no bespoke orchestration.
3. **`watch --copilot`**: the parent `COPILOT_INSIGHTS_PLAN.md` lists this as "not built yet". When it's implemented, cap-exhaustion findings will flow through `change-detector.ts` deduplication for free because the evaluator uses a stable `cap:{scope}:{login}:{month}` fingerprint — each cap-hit alerts once per month.
4. **GitHub Action**: `.github/workflows/copilot-insights.yml` (to be added) runs `copilot sync && copilot report --anonymise --output reports/<date>/dashboard.html` on a weekly cron, commits the HTML to a `copilot-insights-reports` branch, and opens a PR if any new `HH-GH-022` findings were detected. Anonymised so the auto-run doesn't need a logged reason.
5. **Access log**: the `copilot caps` command names individuals and therefore writes to `access_log` via the existing `access-control.ts` plumbing. Scheduled runs use `--anonymise` and skip the reason requirement, consistent with how `copilot report` handles it today.

## Delivery slices (one PR each)

1. **`feat(copilot): detect monthly cap-hit events and persist to cap_events`**
   Pure detection function in `src/services/copilot/cap-detector.ts`, migration `0002_cap_events.sql`, aggregator wire-up, unit tests. No user-facing output yet.

2. **`feat(policy): add HH-GH-022 copilot-cap-exhaustion control`**
   Evaluator, catalog entry, inclusion in `copilot.yaml`, tests covering `capped`, `month-end-hit`, `rationed`, `unconstrained`, and the `min-days-left` parameter.

3. **`feat(copilot): render cap analysis in console and html reports`**
   Sections in both reporters, snapshot tests on the HTML, console tests via existing fixture helpers.

4. **`feat(copilot): cap history on user profile page + copilot caps CLI`**
   Extends `user-profile.ts`, adds the cap-history card to the drill-down HTML, adds the `copilot caps` command, access-log tests.

5. **`feat(copilot): ask supports cap-hit questions`**
   Adds `list_cap_hits` and `get_cap_history` tools to `insights-service.ts` with reason-required guards.

6. **`ci: schedule weekly anonymised copilot insights run`** *(optional; out-of-scope for the first five slices)*
   GitHub Action that runs sync + anonymised report on cron, opens a PR with new findings.

## Tests

- **`cap-detector.test.ts`** — pure function, no DB:
  - Flat-line detection with varied ε values.
  - All four classifications: `capped` (mid-month hit), `month-end-hit` (last-day hit), `rationed` (90% reached far before 99%), `unconstrained` (monotonic).
  - Observed-cap rounding behaviour for totals ending near round numbers vs not.
  - Activity-delta calculation with and without zero-activity days present.
  - Idempotency: running twice on the same input produces identical results.
- **`cap-events-store.test.ts`** — in-memory `node:sqlite`:
  - Migration applies from fresh and from the previous `user_version`.
  - `upsertCapEvents` is idempotent; a re-run with the same input leaves `detected_at` updated but everything else unchanged.
- **`cap-exhaustion-evaluator.test.ts`** — standard evaluator unit-test harness with fixture `cap_events`.
- **`copilot-reporters.test.ts`** — extend to cover the new HTML section and console lines.
- **`cap-cli.test.ts`** — `copilot caps` argument parsing, reason enforcement, and output shape across all formats.

## Open questions

- **Cap-value inference reliability**: the current heuristic (round to nearest 500 if within 50) covers the observed 4,500 / 8,000 / 10,000 tiers cleanly. If a future plan introduces a 4,250 or 6,500 cap, the heuristic will treat the final total as the cap rather than rounding — acceptable, but worth revisiting.
- **Enterprise scope**: the detector is per-user-per-month and doesn't care about scope kind, so enterprise works for free once `cap_events` is populated by the enterprise sync path. Confirm with an enterprise fixture in slice 1.
- **Overage pricing**: users like Cullima who overran the cap (11,661 credits on a 10k tier) imply pay-as-you-go. The report should display the implied overage in dollars once we persist `pricePerUnit` per month; depends on whether that field is stable across months.
- **Anonymised auto-run vs explicit-consent manual run**: the GitHub Action in slice 6 would produce anonymised HTML without reasons. Decide whether to also publish a named-users version somewhere access-controlled (e.g. a private GitHub release only org admins can see).
