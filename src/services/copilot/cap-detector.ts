/**
 * Detects monthly Copilot credit cap-hits from daily per-user usage.
 *
 * Pure, deterministic and DB-free. Given a flat list of daily rows, groups
 * them by (login, month), then classifies each group as `capped`,
 * `month-end-hit`, `rationed` or `unconstrained` based on the cumulative
 * credit curve. Observed cap values are inferred from the data, not
 * hard-coded.
 *
 * @module services/copilot/cap-detector
 */

export interface UserDailyRow {
  login: string;
  /** `YYYY-MM-DD`. */
  day: string;
  aiCreditsUsed: number;
  interactions: number;
}

export type CapClassification = 'capped' | 'month-end-hit' | 'rationed' | 'unconstrained';

export interface CapHit {
  login: string;
  /** `YYYY-MM`. */
  month: string;
  observedCap: number;
  observedCapDollars: number;
  finalTotal: number;
  /** Day cumulative first reached `observedCap` (within `flatlineEpsilon`), or null for `unconstrained`/`rationed`. */
  hitDay: string | null;
  daysLeftInMonth: number;
  classification: CapClassification;
  /** Mean `interactions` on active days before `hitDay`. Zero for non-cap classifications. */
  interactionsBefore: number;
  /** Mean `interactions` on all days after `hitDay` (zeros counted). Zero for non-cap classifications. */
  interactionsAfter: number;
  interactionsDropPct: number | null;
  /** Count of user-day rows with `day > hitDay` in the same month. */
  reportDaysAfterHit: number;
}

export interface CapTier {
  observedCap: number;
  observedCapDollars: number;
  users: string[];
}

export interface CapDetectorOptions {
  /** How close `cum` must be to `finalTotal` to count as flat-lined. Default 50. */
  flatlineEpsilon?: number;
  /** A cap-hit with fewer days left than this counts as `month-end-hit`, not `capped`. Default 3. */
  monthEndThresholdDays?: number;
  /** Minimum gap between 90% and 99% days to classify as `rationed`. Default 7. */
  rationingLookbackDays?: number;
  /** Fraction of `finalTotal` that defines the "90%" marker. Default 0.9. */
  rationingThreshold?: number;
  /** Observed cap rounds to the nearest multiple of this. Default 500. */
  capRoundingBucket?: number;
  /** If `|finalTotal - rounded| < this`, use the rounded value. Default 50. */
  capRoundingEpsilon?: number;
  /** User-months below this total are skipped (not classified). Default 500. */
  minimumFinalTotal?: number;
}

const DEFAULTS: Required<CapDetectorOptions> = {
  flatlineEpsilon: 50,
  monthEndThresholdDays: 3,
  rationingLookbackDays: 7,
  rationingThreshold: 0.9,
  capRoundingBucket: 500,
  capRoundingEpsilon: 50,
  minimumFinalTotal: 500,
};

/** Observed cap: round `finalTotal` to the nearest bucket when within epsilon, else pass through. */
export function roundObservedCap(
  finalTotal: number,
  bucket: number = DEFAULTS.capRoundingBucket,
  epsilon: number = DEFAULTS.capRoundingEpsilon
): number {
  if (bucket <= 0) return finalTotal;
  const rounded = Math.round(finalTotal / bucket) * bucket;
  return Math.abs(rounded - finalTotal) < epsilon ? rounded : finalTotal;
}

/** Days in a calendar month for `YYYY-MM`. */
export function daysInMonth(month: string): number {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Classify a single user-month series and emit a `CapHit`. */
function classifyMonth(
  login: string,
  month: string,
  rows: UserDailyRow[],
  pricePerUnit: number,
  opts: Required<CapDetectorOptions>
): CapHit | null {
  const sorted = [...rows].sort((a, b) => a.day.localeCompare(b.day));
  let cum = 0;
  const cumulative = sorted.map((r) => {
    cum += r.aiCreditsUsed;
    return { ...r, cum };
  });

  const finalTotal = cumulative.length > 0 ? cumulative[cumulative.length - 1].cum : 0;
  if (finalTotal < opts.minimumFinalTotal) return null;

  const observedCap = roundObservedCap(finalTotal, opts.capRoundingBucket, opts.capRoundingEpsilon);
  const observedCapDollars = Math.round(observedCap * pricePerUnit * 100) / 100;
  const monthDays = daysInMonth(month);

  // 1. Flat-line detection: the hit day must have ≥1 subsequent day in the
  //    series with zero credits. Without that subsequent evidence, a final-row
  //    hit is ambiguous (did activity stop because of the cap, or did the user
  //    just finish the month?) — caught by the snapped-month-end branch below.
  const flatIdx = cumulative.findIndex((r, i) => {
    if (finalTotal - r.cum >= opts.flatlineEpsilon) return false;
    const rest = cumulative.slice(i + 1);
    return rest.length > 0 && rest.every((x) => x.aiCreditsUsed < opts.flatlineEpsilon);
  });

  if (flatIdx >= 0) {
    const hit = cumulative[flatIdx];
    const afterFlat = cumulative.slice(flatIdx + 1);
    const hitDayNum = Number(hit.day.slice(-2));
    const daysLeftInMonth = Math.max(0, monthDays - hitDayNum);
    const classification: CapClassification =
      daysLeftInMonth >= opts.monthEndThresholdDays ? 'capped' : 'month-end-hit';
    const beforeActive = cumulative.slice(0, flatIdx).filter((r) => r.interactions > 0);
    const interactionsBefore =
      beforeActive.length > 0
        ? beforeActive.reduce((a, r) => a + r.interactions, 0) / beforeActive.length
        : 0;
    const interactionsAfter =
      afterFlat.length > 0
        ? afterFlat.reduce((a, r) => a + r.interactions, 0) / afterFlat.length
        : 0;
    const interactionsDropPct =
      interactionsBefore > 0 ? (interactionsBefore - interactionsAfter) / interactionsBefore : null;
    return {
      login,
      month,
      observedCap,
      observedCapDollars,
      finalTotal,
      hitDay: hit.day,
      daysLeftInMonth,
      classification,
      interactionsBefore: round1(interactionsBefore),
      interactionsAfter: round1(interactionsAfter),
      interactionsDropPct: interactionsDropPct === null ? null : round3(interactionsDropPct),
      reportDaysAfterHit: afterFlat.length,
    };
  }

  // 2. No flat-line, but last data point lands on a snapped cap near month-end
  //    → treat as month-end-hit. Snapped means observedCap was rounded to a
  //    bucket, i.e. finalTotal sat close to a round number.
  const lastEntry = cumulative[cumulative.length - 1];
  const lastDayNum = Number(lastEntry.day.slice(-2));
  const daysLeftAtEnd = Math.max(0, monthDays - lastDayNum);
  const isSnapped = observedCap !== finalTotal || observedCap % opts.capRoundingBucket === 0;
  const snappedCloseToBucket =
    Math.abs(
      Math.round(finalTotal / opts.capRoundingBucket) * opts.capRoundingBucket - finalTotal
    ) < opts.capRoundingEpsilon;
  if (isSnapped && snappedCloseToBucket && daysLeftAtEnd < opts.monthEndThresholdDays) {
    const beforeActive = cumulative.slice(0, -1).filter((r) => r.interactions > 0);
    const interactionsBefore =
      beforeActive.length > 0
        ? beforeActive.reduce((a, r) => a + r.interactions, 0) / beforeActive.length
        : 0;
    return {
      login,
      month,
      observedCap,
      observedCapDollars,
      finalTotal,
      hitDay: lastEntry.day,
      daysLeftInMonth: daysLeftAtEnd,
      classification: 'month-end-hit',
      interactionsBefore: round1(interactionsBefore),
      interactionsAfter: 0,
      interactionsDropPct: null,
      reportDaysAfterHit: 0,
    };
  }

  // 3. Rationing: 90% reached well before 99%.
  const ninety = cumulative.find((r) => r.cum >= opts.rationingThreshold * finalTotal);
  const ninetyNine = cumulative.find((r) => r.cum >= 0.99 * finalTotal);
  if (ninety && ninetyNine) {
    const gap = daysBetween(ninety.day, ninetyNine.day);
    if (gap >= opts.rationingLookbackDays) {
      return {
        login,
        month,
        observedCap,
        observedCapDollars,
        finalTotal,
        hitDay: null,
        daysLeftInMonth: 0,
        classification: 'rationed',
        interactionsBefore: 0,
        interactionsAfter: 0,
        interactionsDropPct: null,
        reportDaysAfterHit: 0,
      };
    }
  }

  // 4. Monotonic growth without rationing — unconstrained.
  return {
    login,
    month,
    observedCap,
    observedCapDollars,
    finalTotal,
    hitDay: null,
    daysLeftInMonth: 0,
    classification: 'unconstrained',
    interactionsBefore: 0,
    interactionsAfter: 0,
    interactionsDropPct: null,
    reportDaysAfterHit: 0,
  };
}

/** Detect cap-hits from a flat list of daily rows (any order, mixed users). */
export function computeCapHits(
  rows: readonly UserDailyRow[],
  pricePerUnit: number,
  options: CapDetectorOptions = {}
): CapHit[] {
  const opts: Required<CapDetectorOptions> = { ...DEFAULTS, ...options };
  const byKey = new Map<string, UserDailyRow[]>();
  for (const row of rows) {
    const month = row.day.slice(0, 7);
    const key = `${row.login} ${month}`;
    const list = byKey.get(key);
    if (list) list.push(row);
    else byKey.set(key, [row]);
  }
  const hits: CapHit[] = [];
  for (const [key, group] of byKey) {
    const [login, month] = key.split(' ');
    const hit = classifyMonth(login, month, group, pricePerUnit, opts);
    if (hit) hits.push(hit);
  }
  return hits.sort(
    (a, b) =>
      a.month.localeCompare(b.month) ||
      a.classification.localeCompare(b.classification) ||
      a.login.localeCompare(b.login)
  );
}

/** Group cap-hits by observed cap to reveal plan tiers. Excludes `unconstrained`. */
export function groupCapTiers(hits: readonly CapHit[]): CapTier[] {
  const byCap = new Map<number, { dollars: number; users: Set<string> }>();
  for (const h of hits) {
    if (h.classification === 'unconstrained') continue;
    const entry = byCap.get(h.observedCap) ?? {
      dollars: h.observedCapDollars,
      users: new Set<string>(),
    };
    entry.users.add(h.login);
    byCap.set(h.observedCap, entry);
  }
  return Array.from(byCap.entries())
    .map(([observedCap, { dollars, users }]) => ({
      observedCap,
      observedCapDollars: dollars,
      users: Array.from(users).sort(),
    }))
    .sort((a, b) => a.observedCap - b.observedCap);
}

function daysBetween(fromDay: string, toDay: string): number {
  return Math.round(
    (new Date(`${toDay}T00:00:00Z`).getTime() - new Date(`${fromDay}T00:00:00Z`).getTime()) /
      86_400_000
  );
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
