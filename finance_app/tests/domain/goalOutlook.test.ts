import { describe, expect, it } from 'vitest';
import { Goal, fillGoalFromAccounts, goalFieldsFromAccounts, goalIncomeRate, goalOutlook, goalRates, inflationFactor, partsTotal, projectGoal } from '@domain/planning/goals';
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

describe('parts of a goal', () => {
  const plan = (g: Partial<Goal> = {}) => goal({
    type: 'property', targetCents: 100_000_00, currentCents: 10_000_00, contributionCents: 1_000_00, annualRatePercent: 0,
    parts: [{ id: 'fence', name: 'Fence', amountCents: 5_000_00 }, { id: 'land', name: 'Land', amountCents: 40_000_00, date: '2028-07-01' }, { id: 'shed', name: 'Shed', amountCents: 6_000_00, date: '2029-01-01' }], ...g,
  });

  it('count towards the target, unlike a withdrawal that is paid back', () => {
    // $90,000 to go at $1,000 a month is 90 months, however much of it has been spent on the way.
    expect(projectGoal(plan(), TODAY).projectedDate).toBe('2033-07-01');
    expect(projectGoal(plan({ parts: [] }), TODAY).projectedDate).toBe('2033-07-01');
    const paidBack = projectGoal(plan({ parts: [], oneOffs: [{ date: '2028-07-01', amountCents: -40_000_00 }] }), TODAY);
    expect(paidBack.projectedDate).toBe('2036-11-01'); // 40 more months
  });

  it('are paid for on their date, and say when they could be', () => {
    const o = goalOutlook(plan(), TODAY);
    expect(o.parts.map((p) => p.id)).toEqual(['land', 'shed', 'fence']); // by date, then those without one
    const at = (id: string) => o.parts.find((p) => p.id === id)!.timing!.expected;
    // $40,000 is there after 30 payments: 1 July 2028. That leaves nothing, so the shed's $6,000 takes six more.
    expect(at('land')).toEqual({ affordableFrom: '2028-07-01', paidFor: '2028-07-01', costCents: 40_000_00, shortByCents: 0 });
    expect(at('shed')).toEqual({ affordableFrom: '2029-01-01', paidFor: '2029-01-01', costCents: 6_000_00, shortByCents: 0 });
    // No date: the money stays in savings, and counts from when it is there.
    expect(at('fence')).toMatchObject({ affordableFrom: '2029-06-01', paidFor: null });
    expect(o.restCents).toBe(49_000_00);
    // The total has no drop in it; what is left in savings does.
    const total = o.cases[1].points; const left = o.leftPoints!;
    expect(total.every((x, i) => i === 0 || x.balanceCents >= total[i - 1].balanceCents)).toBe(true);
    expect(left.find((x) => x.date === '2028-07-01')!.balanceCents).toBe(0);
    expect(left.find((x) => x.date === '2028-06-30')!.balanceCents).toBe(39_000_00);
  });

  it('wait until the savings cover them, in order, and say how much is missing', () => {
    const o = goalOutlook(plan({ contributionCents: 500_00 }), TODAY);
    const [land, shed] = o.parts.map((p) => p.timing!.expected);
    expect(land).toMatchObject({ affordableFrom: '2031-01-01', paidFor: '2031-01-01', shortByCents: 15_000_00 });
    expect(shed).toMatchObject({ paidFor: '2032-01-01', shortByCents: 18_000_00 }); // still waiting behind the land
    // One that is affordable early is still paid for on its own date.
    expect(goalOutlook(plan({ currentCents: 60_000_00 }), TODAY).parts[0].timing!.expected).toMatchObject({ affordableFrom: TODAY, paidFor: '2028-07-01' });
    expect(goalOutlook(plan({ contributionCents: 0 }), TODAY).parts[0].timing!.expected).toMatchObject({ affordableFrom: null, paidFor: null, shortByCents: 30_000_00 });
  });

  it('give up the interest the money would have earned', () => {
    const g = plan({ annualRatePercent: 6, currentCents: 45_000_00, contributionCents: 0, targetDate: '2030-07-01', parts: [{ id: 'land', name: 'Land', amountCents: 40_000_00, date: '2028-07-01' }] });
    const o = goalOutlook(g, TODAY);
    const growth = (cents: number, months: number) => cents * Math.pow(1.005, months);
    near(o.cases[1].leftOnTargetDate!, growth(growth(45_000_00, 30) - 40_000_00, 24), 3);
    near(o.cases[1].onTargetDate!.cents, o.cases[1].leftOnTargetDate! + 40_000_00);
    near(o.partsGrowthLost!.cents, growth(40_000_00, 24) - 40_000_00, 3);
    expect(o.partsGrowthLost!.date).toBe('2030-07-01');
  });

  it('work out one contribution that has everything ready on time', () => {
    // The land needs $30,000 in 30 months; the whole goal, by 2040, much less a month.
    const p = projectGoal(plan({ targetDate: '2040-01-01' }), TODAY);
    expect(p).toMatchObject({ requiredContributionCents: 1_000_00, requiredForPart: { name: 'Land', date: '2028-07-01' } });
    expect(p.explanation).toMatch(/every part ready on its date/);
    // With the whole goal due soon after, that needs the most instead, and it counts the parts already bought.
    const soon = projectGoal(plan({ targetDate: '2030-01-01' }), TODAY);
    expect(soon).toMatchObject({ requiredContributionCents: 1_875_00, requiredForPart: null }); // $90,000 over 48 months
    const withInterest = plan({ targetDate: '2034-06-30', annualRatePercent: 5, contributionIncreasePercent: 2.5 });
    const need = projectGoal(withInterest, TODAY).requiredContributionCents!;
    const check = (c: number) => {
      const g = { ...withInterest, contributionCents: c };
      return projectGoal(g, TODAY).reachesTargetByDate && goalOutlook(g, TODAY).parts.every((x) => !x.date || x.timing!.expected.affordableFrom! <= x.date);
    };
    expect(check(need)).toBe(true);
    expect(check(need - 1)).toBe(false);
  });

  it('keep counting once paid for', () => {
    const parts = [{ id: 'land', name: 'Land', amountCents: 40_000_00, date: '2025-12-01', paidOn: '2025-12-10' }, { id: 'shed', name: 'Shed', amountCents: 6_000_00 }];
    const g = plan({ parts, currentCents: 4_000_00 });
    const p = projectGoal(g, TODAY);
    expect(p).toMatchObject({ savedCents: 44_000_00, paidCents: 40_000_00, remainingCents: 56_000_00, projectedDate: '2030-09-01' });
    const o = goalOutlook(g, TODAY);
    expect(o.parts.map((x) => [x.id, !!x.timing])).toEqual([['land', false], ['shed', true]]);
    expect(o.cases[1].points[0].balanceCents).toBe(44_000_00);
    expect(projectGoal(plan({ currentCents: 0, parts: [{ id: 'all', name: 'All', amountCents: 100_000_00, paidOn: '2025-12-10' }] }), TODAY)).toMatchObject({ remainingCents: 0, projectedDate: TODAY });
  });

  it('rise with inflation when the target is in today’s dollars', () => {
    const g = plan({ targetInTodaysDollars: true, currentCents: 200_000_00, parts: [{ id: 'land', name: 'Land', amountCents: 40_000_00, date: '2028-01-01' }] });
    const o = goalOutlook(g, TODAY, { inflationPercent: 3 });
    near(o.parts[0].timing!.expected.costCents, 40_000_00 * Math.pow(1.03, 730 / 365.25), 2);
    // Enough today, and the money sits at 0% interest: what is left still covers the rest at later prices for now.
    expect(o.cases[1].projectedDate).toBe(TODAY);
    // Without interest or inflation the two ways of counting are the same.
    const plain = goalOutlook({ ...g, currentCents: 10_000_00 }, TODAY, { inflationPercent: 0 });
    expect(plain.cases[1].projectedDate).toBe('2033-07-01');
  });

  it('take a date that has passed as today', () => {
    const g = plan({ parts: [{ id: 'land', name: 'Land', amountCents: 12_000_00, date: '2025-06-01' }] });
    expect(goalOutlook(g, TODAY).parts[0].timing!.expected).toMatchObject({ affordableFrom: '2026-03-01', paidFor: '2026-03-01', shortByCents: 2_000_00 });
    expect(goalOutlook({ ...g, currentCents: 12_000_00 }, TODAY).parts[0].timing!.expected).toMatchObject({ paidFor: TODAY });
  });

  it('take yearly income from the savings the goal needs at the end', () => {
    const o = goalOutlook(plan({ incomeRatePercent: 4 }), TODAY);
    expect(o.cases[1]).toMatchObject({ target: { cents: 100_000_00 }, yearlyIncome: { cents: 2_160_00 } }); // 4% of $54,000
  });

  it('must fit in the target', () => {
    expect(partsTotal(plan())).toEqual({ partsCents: 51_000_00, restCents: 49_000_00, overCents: 0 });
    expect(partsTotal(plan({ targetCents: 50_000_00 }))).toMatchObject({ restCents: 0, overCents: 1_000_00 });
  });
});
