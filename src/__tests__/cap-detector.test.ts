import { describe, expect, it } from '@jest/globals';
import {
  computeCapHits,
  daysInMonth,
  groupCapTiers,
  roundObservedCap,
  type UserDailyRow,
} from '../services/copilot/cap-detector.js';

/**
 * Build a user's daily rows for one month from a sparse `{ day: [credits, interactions] }` map.
 * Days not present in the map are omitted, matching GitHub's zero-activity-day behaviour.
 */
function series(
  login: string,
  month: string,
  days: Record<string, [credits: number, interactions: number]>
): UserDailyRow[] {
  return Object.entries(days).map(([d, [credits, interactions]]) => ({
    login,
    day: `${month}-${d.padStart(2, '0')}`,
    aiCreditsUsed: credits,
    interactions,
  }));
}

describe('roundObservedCap', () => {
  it('snaps to nearest 500 when within 50', () => {
    expect(roundObservedCap(4500)).toBe(4500);
    expect(roundObservedCap(4464)).toBe(4500);
    expect(roundObservedCap(4549)).toBe(4500);
    expect(roundObservedCap(4550)).toBe(4550);
    expect(roundObservedCap(10000)).toBe(10000);
  });

  it('passes through values more than epsilon away from any bucket', () => {
    expect(roundObservedCap(11661)).toBe(11661);
    expect(roundObservedCap(9668)).toBe(9668);
    expect(roundObservedCap(4420)).toBe(4420);
  });

  it('respects custom bucket and epsilon', () => {
    expect(roundObservedCap(1050, 1000, 100)).toBe(1000);
    expect(roundObservedCap(1050, 1000, 10)).toBe(1050);
  });
});

describe('daysInMonth', () => {
  it('handles standard, short and leap months', () => {
    expect(daysInMonth('2026-01')).toBe(31);
    expect(daysInMonth('2026-02')).toBe(28);
    expect(daysInMonth('2024-02')).toBe(29);
    expect(daysInMonth('2026-11')).toBe(30);
  });
});

describe('computeCapHits', () => {
  it('classifies a mid-month flat-line as `capped`', () => {
    const rows = series('ahmed', '2026-11', {
      '02': [1000, 10],
      '05': [1500, 20],
      '08': [1500, 12],
      '11': [500, 8], // cum 4,500 ← hit day
      '12': [0, 5],
      '15': [0, 0],
      '20': [0, 2],
    });
    const hits = computeCapHits(rows, 0.01);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      login: 'ahmed',
      month: '2026-11',
      classification: 'capped',
      observedCap: 4500,
      observedCapDollars: 45,
      finalTotal: 4500,
      hitDay: '2026-11-11',
      daysLeftInMonth: 19,
      reportDaysAfterHit: 3,
    });
    // interactionsBefore = mean of pre-hit active days (10, 20, 12) = 14
    // interactionsAfter = mean of post-hit days including zero-activity (5, 0, 2) ≈ 2.33
    expect(hits[0].interactionsBefore).toBeCloseTo(14, 1);
    expect(hits[0].interactionsAfter).toBeCloseTo(2.3, 1);
    expect(hits[0].interactionsDropPct).toBeCloseTo((14 - 2.333) / 14, 2);
  });

  it('classifies a last-day flat-line as `month-end-hit`', () => {
    const rows = series('cullima', '2026-09', {
      '05': [3000, 10],
      '20': [3000, 5],
      '25': [2000, 4],
      '30': [2000, 2], // cum 10,000 on the last day of September
    });
    const hits = computeCapHits(rows, 0.01);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      classification: 'month-end-hit',
      observedCap: 10000,
      observedCapDollars: 100,
      hitDay: '2026-09-30',
      daysLeftInMonth: 0,
      reportDaysAfterHit: 0,
    });
  });

  it('classifies a user who reaches 90% long before 99% as `rationed`', () => {
    // final total 7866 is not near a 500-bucket, so the snapped-month-end
    // branch doesn't fire. 90% day is 2026-10-14; 99% day is 2026-10-30 — 16 days.
    const rows = series('hamilton', '2026-10', {
      '01': [500, 10],
      '04': [1500, 12],
      '07': [2000, 15],
      '10': [1500, 14],
      '14': [1600, 20], // cum 7100 (~0.903 × 7866 ← 90%)
      '20': [100, 3],
      '25': [200, 4],
      '30': [466, 2], // cum 7866
    });
    const hits = computeCapHits(rows, 0.01);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      login: 'hamilton',
      classification: 'rationed',
      hitDay: null,
      reportDaysAfterHit: 0,
      interactionsBefore: 0,
      interactionsAfter: 0,
      interactionsDropPct: null,
    });
    expect(hits[0].finalTotal).toBeCloseTo(7866, 0);
  });

  it('classifies a monotonic climb reaching a non-round total as `unconstrained`', () => {
    // Total 1320 doesn't snap to 1000 or 1500 (epsilon 50); 90% and 99% days
    // are too close to count as rationed. No flat-line.
    const rows = series('steady', '2026-10', {
      '05': [100, 5],
      '10': [120, 6],
      '15': [200, 7],
      '20': [200, 8],
      '25': [200, 9],
      '28': [250, 10],
      '30': [250, 12], // cum 1320
    });
    const hits = computeCapHits(rows, 0.01);
    expect(hits).toHaveLength(1);
    expect(hits[0].classification).toBe('unconstrained');
    expect(hits[0].hitDay).toBeNull();
  });

  it('skips user-months with zero credits', () => {
    const rows = series('idle', '2026-10', { '05': [0, 10], '12': [0, 4] });
    expect(computeCapHits(rows, 0.01)).toEqual([]);
  });

  it('handles multiple users across multiple months in one call', () => {
    const rows = [
      ...series('ahmed', '2026-11', {
        '01': [2000, 10],
        '11': [2500, 12],
        '20': [0, 3],
      }),
      ...series('cullima', '2026-09', {
        '20': [5000, 10],
        '30': [5000, 8],
      }),
    ];
    const hits = computeCapHits(rows, 0.01);
    expect(hits).toHaveLength(2);
    const byLogin = Object.fromEntries(hits.map((h) => [h.login, h]));
    expect(byLogin.ahmed.classification).toBe('capped');
    expect(byLogin.cullima.classification).toBe('month-end-hit');
  });

  it('is deterministic — same input produces identical output', () => {
    const rows = series('x', '2026-11', { '05': [1000, 4], '15': [3500, 6], '20': [0, 1] });
    expect(computeCapHits(rows, 0.01)).toEqual(computeCapHits(rows, 0.01));
  });

  it('respects a custom `monthEndThresholdDays`', () => {
    const rows = series('x', '2026-11', { '05': [2000, 10], '25': [2500, 8], '28': [0, 2] });
    const strict = computeCapHits(rows, 0.01, { monthEndThresholdDays: 2 });
    expect(strict[0].classification).toBe('capped');
    const loose = computeCapHits(rows, 0.01, { monthEndThresholdDays: 10 });
    expect(loose[0].classification).toBe('month-end-hit');
  });

  it('converts credits to dollars via the supplied price per unit', () => {
    const rows = series('x', '2026-11', { '10': [4500, 10], '20': [0, 2] });
    expect(computeCapHits(rows, 0.01)[0].observedCapDollars).toBe(45);
    expect(computeCapHits(rows, 0.005)[0].observedCapDollars).toBe(22.5);
  });
});

describe('groupCapTiers', () => {
  it('groups hits by observed cap, sorted ascending; excludes unconstrained', () => {
    const rows = [
      ...series('ahmed', '2026-11', { '01': [2000, 10], '11': [2500, 12], '20': [0, 3] }),
      ...series('karen', '2026-11', { '01': [2000, 8], '11': [2500, 10], '18': [0, 4] }),
      ...series('cullima', '2026-09', { '20': [5000, 10], '30': [5000, 8] }),
      ...series('steady', '2026-10', {
        '05': [100, 5],
        '10': [120, 6],
        '15': [200, 7],
        '20': [200, 8],
        '30': [700, 12], // total 1320 — unconstrained
      }),
    ];
    const hits = computeCapHits(rows, 0.01);
    const tiers = groupCapTiers(hits);
    expect(tiers).toEqual([
      { observedCap: 4500, observedCapDollars: 45, users: ['ahmed', 'karen'] },
      { observedCap: 10000, observedCapDollars: 100, users: ['cullima'] },
    ]);
  });
});
