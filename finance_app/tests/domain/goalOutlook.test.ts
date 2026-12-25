import { describe, expect, it } from 'vitest';
import { Goal, fillGoalFromAccounts, goalFieldsFromAccounts, goalIncomeRate, goalOutlook, goalRates, inflationFactor, projectGoal } from '@domain/planning/goals';
import { compoundGrowth } from '@domain/planning/compound';

// Invented goals and figures.
const TODAY = '2026-01-01';
const goal = (g: Partial<Goal> = {}): Goal => ({
  id: 'g', name: 'Later', type: 'retirement', targetCents: 100_000_00, currentCents: 50_000_00,
  contributionCents: 0, contributionFrequency: 'monthly', annualRatePercent: 6, ...g,
});
const near = (actual: number, expected: number, within = 1) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(within);
const caseOf = (g: Goal, key: string, inflationPercent = 0) => goalOutlook(g, TODAY, { inflationPercent }).cases.find((c) => c.key === key)!;

describe('one-off withdrawals', () => {
  it('stop earning on the day the money leaves, not at the end of the period', () => {
    // Yearly contributions, money out on 2 July (day 182 of 365): half a year of growth on everything, half on the rest.
    const g = goal({ contributionFrequency: 'annually', targetCents: 1_000_000_00, targetDate: '2027-01-01', oneOffs: [{ date: '2026-07-02', amountCents: -20_000_00, label: 'Land' }] });
    const year = Math.pow(1 + 0.06 / 12, 12);
    const expected = (50_000_00 * Math.pow(year, 182 / 365) - 20_000_00) * Math.pow(year, 183 / 365);
    near(caseOf(g, 'expected').onTargetDate!.cents, expected);
  });

  it('compares the balance with and without the withdrawal', () => {
    const g = goal({ currentCents: 300_000_00, targetCents: 400_000_00, contributionCents: 1_000_00, targetDate: '2035-01-01', oneOffs: [{ date: '2029-01-01', amountCents: -150_000_00, label: 'Block of land' }] });
    const o = goalOutlook(g, TODAY);
    const i = 0.005;
    const grow = (n: number) => Math.pow(1 + i, n);
    const without = 300_000_00 * grow(108) + 1_000_00 * ((grow(108) - 1) / i);
    expect(o.effect).toMatchObject({ date: '2035-01-01', withdrawnCents: 150_000_00 });
    near(o.effect!.withoutCents, without);
    near(o.effect!.withCents, without - 150_000_00 * grow(72));
    near(o.effect!.growthLostCents, 150_000_00 * (grow(72) - 1));
    expect(o.effect!.reachedWithout! < projectGoal(g, TODAY).projectedDate!).toBe(true);
    expect(o.withdrawals).toEqual([{ date: '2029-01-01', label: 'Block of land', amountCents: 150_000_00 }]);
    // The chart drops on the day.
    const at = (d: string) => o.cases[1].points.find((p) => p.date === d)!.balanceCents;
    expect(at('2028-12-31') - at('2029-01-01')).toBeGreaterThan(145_000_00);
  });

  it('says when a goal falls below its target again, and when it recovers', () => {
    const g = goal({ currentCents: 95_000_00, contributionCents: 1_000_00, annualRatePercent: 0, oneOffs: [{ date: '2027-01-15', amountCents: -12_000_00, label: 'Land' }] });
    const p = projectGoal(g, TODAY);
    expect(p.projectedDate).toBe('2026-06-01');
    // 107,000 on 1 Jan 2027, 95,000 after the withdrawal, five more payments.
    expect(p.dropsBelow).toEqual({ date: '2027-01-15', label: 'Land', backOn: '2027-06-01' });
    expect(p.explanation).toMatch(/Land on 15 Jan 2027 takes it below the target again until around 01 Jun 2027/);
    expect(projectGoal({ ...g, targetDate: '2027-03-01' }, TODAY).reachesTargetByDate).toBe(false);
    expect(projectGoal({ ...g, targetDate: '2026-12-01' }, TODAY).reachesTargetByDate).toBe(true);
    expect(projectGoal({ ...g, targetDate: '2027-07-01' }, TODAY).reachesTargetByDate).toBe(true);
    // Already there today: the drop still shows.
    expect(projectGoal({ ...g, currentCents: 100_000_00, contributionCents: 0 }, TODAY).dropsBelow).toEqual({ date: '2027-01-15', label: 'Land', backOn: null });
  });

  it('counts a goal as reached when the withdrawal is what it was for', () => {
    const p = projectGoal(goal({ type: 'land', currentCents: 90_000_00, contributionCents: 1_000_00, annualRatePercent: 0, oneOffs: [{ date: '2026-11-01', amountCents: -100_000_00 }] }), TODAY);
    expect(p.projectedDate).toBe('2026-11-01');
    expect(p.dropsBelow?.label).toBe('Withdrawal');
  });

  it('never takes out more than is there, and says how much is missing', () => {
    const g = goal({ currentCents: 10_000_00, annualRatePercent: 0, targetDate: '2028-01-01', oneOffs: [{ date: '2027-01-01', amountCents: -15_000_00, label: 'Land' }] });
    const p = projectGoal(g, TODAY);
    expect(p.shortfalls).toEqual([{ date: '2027-01-01', label: 'Land', shortByCents: 5_000_00 }]);
    expect(goalOutlook(g, TODAY).effect).toMatchObject({ withdrawnCents: 10_000_00, withCents: 0, withoutCents: 10_000_00, growthLostCents: 0 });
    // The contribution needed covers the whole withdrawal: 90,000 + 15,000 still to find over 24 payments.
    expect(p.requiredContributionCents).toBe(105_000_00 / 24);
  });

  it('ignores one-offs already in the balance, and still counts one-off contributions', () => {
    expect(goalOutlook(goal({ oneOffs: [{ date: '2025-12-31', amountCents: -1_000_00 }] }), TODAY)).toMatchObject({ withdrawals: [], effect: null });
    expect(projectGoal(goal({ annualRatePercent: 0, oneOffs: [{ date: '2026-03-10', amountCents: 50_000_00 }] }), TODAY).projectedDate).toBe('2026-03-10');
  });
});

describe('yearly contribution increases', () => {
  it('match the compound growth calculator', () => {
    const c = compoundGrowth({ openingCents: 50_000_00, contributionCents: 1_000_00, contributionFrequency: 'monthly', annualRatePercent: 6, compounding: 'monthly', years: 5, contributionIncreasePercent: 2.5 });
    const g = goal({ targetCents: 900_000_00, contributionCents: 1_000_00, contributionIncreasePercent: 2.5, targetDate: '2031-01-01' });
    near(caseOf(g, 'expected').onTargetDate!.cents, c.finalCents);
    expect(projectGoal(g, TODAY).explanation).toMatch(/\$1,000\.00 per month, increasing 2\.5% a year,/);
  });

  it('are part of the contribution needed by a date', () => {
    const g = goal({ targetCents: 200_000_00, contributionIncreasePercent: 3, contributionFrequency: 'fortnightly', targetDate: '2032-06-15' });
    const need = projectGoal(g, TODAY).requiredContributionCents!;
    const end = (c: number) => caseOf({ ...g, contributionCents: c }, 'expected').onTargetDate!.cents;
    expect(end(need)).toBeGreaterThanOrEqual(200_000_00);
    expect(end(need - 1)).toBeLessThan(200_000_00);
    expect(projectGoal({ ...g, contributionCents: need }, TODAY).reachesTargetByDate).toBe(true);
    expect(projectGoal({ ...g, contributionCents: need - 1 }, TODAY).reachesTargetByDate).toBe(false);
  });
});

describe('conservative, expected and optimistic returns', () => {
  it('follow the expected return until they are chosen', () => {
    expect(goalRates(goal())).toEqual({ conservative: 4, expected: 6, optimistic: 8 });
    expect(goalRates(goal({ annualRatePercent: 1.25 }))).toEqual({ conservative: 0, expected: 1.25, optimistic: 3.25 });
    expect(goalRates(goal({ lowRatePercent: 3, highRatePercent: 9.5 }))).toEqual({ conservative: 3, expected: 6, optimistic: 9.5 });
    expect(goalRates(goal({ lowRatePercent: 0 })).conservative).toBe(0);
  });

  it('give three dates in order, or one projection when there is no return', () => {
    const o = goalOutlook(goal({ contributionCents: 500_00 }), TODAY);
    const [low, mid, high] = o.cases.map((c) => c.projectedDate!);
    expect(high < mid && mid < low).toBe(true);
    expect(mid).toBe(projectGoal(goal({ contributionCents: 500_00 }), TODAY).projectedDate);
    expect(o.hasRange).toBe(true);
    expect(goalOutlook(goal({ annualRatePercent: 0 }), TODAY).hasRange).toBe(false);
  });
});

describe("today's dollars and income", () => {
  it('shows what a future amount buys at today’s prices', () => {
    const c = caseOf(goal({ annualRatePercent: 0, targetDate: '2036-01-01' }), 'expected', 3);
    near(c.onTargetDate!.todayCents, 50_000_00 / Math.pow(1.03, 3652 / 365.25));
    expect(inflationFactor(TODAY, TODAY, 3)).toBe(1);
  });

  it('raises a target that is in today’s dollars', () => {
    const g = goal({ contributionCents: 1_000_00, targetInTodaysDollars: true, targetDate: '2032-01-01' });
    const plain = projectGoal({ ...g, targetInTodaysDollars: false }, TODAY, { inflationPercent: 3 });
    const real = projectGoal(g, TODAY, { inflationPercent: 3 });
    expect(real.projectedDate! > plain.projectedDate!).toBe(true);
    expect(real.requiredContributionCents!).toBeGreaterThan(plain.requiredContributionCents!);
    const c = caseOf(g, 'expected', 3);
    expect(c.target!.todayCents).toBe(100_000_00);
    expect(c.target!.cents).toBe(Math.round(100_000_00 * inflationFactor(TODAY, c.projectedDate!, 3)));
    expect(real.explanation).toMatch(/\$100,000\.00 in today's dollars, with 3% inflation/);
    expect(projectGoal(g, TODAY).projectedDate).toBe(plain.projectedDate);
    // Needed by the date, with the target raised: the balance just covers it.
    const at = caseOf({ ...g, contributionCents: real.requiredContributionCents! }, 'expected', 3).onTargetDate!;
    expect(at.todayCents).toBeGreaterThanOrEqual(100_000_00);
    expect(at.todayCents).toBeLessThan(100_010_00);
  });

  it('estimates yearly income once the target is reached', () => {
    const c = caseOf(goal({ contributionCents: 1_000_00 }), 'expected', 3);
    expect(c.yearlyIncome!.cents).toBe(4_000_00);
    expect(c.yearlyIncome!.todayCents).toBe(Math.round(c.target!.todayCents * 0.04));
    expect(caseOf(goal({ contributionCents: 1_000_00, incomeRatePercent: 5 }), 'expected').yearlyIncome!.cents).toBe(5_000_00);
    expect(goalIncomeRate({ type: 'holiday' })).toBe(0);
    expect(goalIncomeRate({ type: 'retirement', incomeRatePercent: 0 })).toBe(0);
    expect(caseOf(goal({ type: 'holiday' }), 'expected').yearlyIncome).toBeNull();
    expect(caseOf(goal({ annualRatePercent: 0 }), 'expected').yearlyIncome).toBeNull(); // never reached
  });

  it('uses the forecast’s investment return for investments and super', () => {
    const saver = { name: 'Saver', type: 'savings' as const, interestRate: 4, balance: { balanceCents: 100000 } };
    const fund = { name: 'Fund', type: 'superannuation' as const, interestRate: null, balance: { balanceCents: 300000 } };
    expect(goalFieldsFromAccounts([fund, saver], 6)).toEqual({ name: 'Fund', annualRatePercent: 5.5 });
    expect(goalFieldsFromAccounts([fund, saver]).annualRatePercent).toBe(0);
    expect(goalFieldsFromAccounts([{ ...saver, interestRate: null }], 6).annualRatePercent).toBe(0);
    expect(fillGoalFromAccounts({ name: '', annualRatePercent: 0 }, [fund], [], 6)).toEqual({ name: 'Fund', annualRatePercent: 6 });
  });
});
