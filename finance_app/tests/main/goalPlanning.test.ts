import { describe, expect, it } from 'vitest';
import { testCtx } from '../helpers/ctx';
import { AppDatabase } from '@main/db/database';
import { MIGRATIONS, SCHEMA_VERSION, migrate } from '@main/db/schema';
import { addBalance, listAccounts, saveAccount, staleInvestmentBalances, updateSettings } from '@main/services/core';
import { dataWarnings } from '@main/services/insights';
import { buildAssumptions, compareSnapshots, listGoals, listSnapshots, payGoalPart, plannedWithdrawals, saveGoal, saveSnapshot } from '@main/services/planning';
import { exportCsv } from '@main/services/output';
import { runForecast } from '@domain/planning/forecast';
import type { Goal } from '@domain/planning/goals';

// Invented accounts, goals and figures.
const GOAL: Goal = { id: '', name: 'Later', type: 'retirement', targetCents: 500_000_00, currentCents: 0, contributionCents: 1_000_00, contributionFrequency: 'monthly', annualRatePercent: 6 };
const LAND = { date: '2027-06-01', amountCents: -80_000_00, label: 'Land' };

async function setUp() {
  const ctx = await testCtx('2026-12-24');
  const saver = saveAccount(ctx, { name: 'Saver', type: 'savings' });
  const shares = saveAccount(ctx, { name: 'Shares', type: 'brokerage' });
  const fund = saveAccount(ctx, { name: 'Fund', type: 'superannuation' });
  addBalance(ctx, saver, '2026-12-20', 100_000_00, 'manual', null);
  addBalance(ctx, shares, '2026-12-20', 60_000_00, 'manual', null);
  addBalance(ctx, fund, '2026-12-20', 200_000_00, 'manual', null);
  const contribution = (account: string, date: string, cents: number) => ctx.db.run(
    `INSERT INTO transactions(id, account_id, date, amount_cents, original_description, clean_description, status, created_at, updated_at) VALUES(?,?,?,?,'x','x','posted','x','x')`, [ctx.id(), account, date, cents]);
  return { ctx, saver, shares, fund, contribution };
}

describe('goal projections', () => {
  it('keeps every new field, and leaves the ones not chosen to follow the goal', async () => {
    const { ctx, saver } = await setUp();
    const id = saveGoal(ctx, { ...GOAL, accountIds: [saver], oneOffs: [LAND], contributionIncreasePercent: 2.5, targetInTodaysDollars: true, highRatePercent: 9 });
    const g = listGoals(ctx).find((x) => x.id === id)!;
    expect(g).toMatchObject({ contributionIncreasePercent: 2.5, targetInTodaysDollars: true, lowRatePercent: null, highRatePercent: 9, incomeRatePercent: null, oneOffs: [LAND] });
    expect(g.outlook.cases.map((c) => c.ratePercent)).toEqual([4, 6, 9]);
    expect(g.outlook).toMatchObject({ incomeRatePercent: 4, inflationPercent: 3 });
    expect(g.outlook.effect!.withdrawnCents).toBe(80_000_00);
    updateSettings(ctx, { forecast: { inflationPercent: 0, wageGrowthPercent: 0, savingsInterestPercent: 4, investmentReturnPercent: 5, lowBalanceThresholdCents: 0 } });
    expect(listGoals(ctx)[0].projection.projectedDate! < g.projection.projectedDate!).toBe(true);
    expect(() => saveGoal(ctx, { ...GOAL, lowRatePercent: 7 })).toThrow(/conservative return is higher/);
    expect(() => saveGoal(ctx, { ...GOAL, highRatePercent: 5 })).toThrow(/optimistic return is lower/);
    expect(() => saveGoal(ctx, { ...GOAL, incomeRatePercent: 101 })).toThrow(/income percentage/);
    const csv = exportCsv(ctx, 'goals', { start: '2026-01-01', end: '2026-12-24' });
    expect(csv).toMatch(/Planned withdrawals/);
    expect(csv).toMatch(/80000/);
  });

  it('upgrades existing goals without changing what they project', async () => {
    const db = await AppDatabase.openMemory();
    for (const m of MIGRATIONS.filter((x) => x.version <= 5)) m.up(db);
    db.run("INSERT INTO meta(key, value) VALUES('schema_version', '5') ON CONFLICT(key) DO UPDATE SET value = '5'");
    db.run(`INSERT INTO goals(id, name, type, target_cents, current_cents, contribution_cents, contribution_frequency, rate_percent, one_offs, created_at)
      VALUES('g', 'Trip', 'holiday', 100000, 5000, 1000, 'monthly', 3, '[{"date":"2027-01-05","amountCents":2000}]', 'x')`);
    expect(migrate(db)).toEqual({ from: 5, to: SCHEMA_VERSION });
    expect(db.get("SELECT rate_percent, one_offs, low_rate_percent, high_rate_percent, contribution_increase_percent, target_in_todays_dollars, income_rate_percent FROM goals WHERE id = 'g'")).toEqual({
      rate_percent: 3, one_offs: '[{"date":"2027-01-05","amountCents":2000}]', low_rate_percent: null, high_rate_percent: null, contribution_increase_percent: 0, target_in_todays_dollars: 0, income_rate_percent: null,
    });
  });
});

describe('planned withdrawals in the forecast', () => {
  it('take the money out of cash, or sell investments when the goal says so', async () => {
    const { ctx, saver, shares } = await setUp();
    const before = runForecast(buildAssumptions(ctx, 12).assumptions);
    const id = saveGoal(ctx, { ...GOAL, accountIds: [saver, shares], oneOffs: [LAND, { date: '2027-01-01', amountCents: 5_000_00 }] });
    const a = buildAssumptions(ctx, 12).assumptions;
    expect(a.oneOffs).toEqual([{ id: `goal-${id}-0`, date: '2027-06-01', amountCents: -80_000_00, label: 'Land', fromInvestments: undefined, source: 'Planned withdrawal in your goal “Later”' }]);
    const cash = runForecast(a);
    expect(cash.end.investmentsCents).toBe(before.end.investmentsCents);
    // The money is gone, and so is the interest it would have earned.
    const lost = before.end.cashCents + before.end.keptSavingsCents - cash.end.cashCents - cash.end.keptSavingsCents;
    expect(lost).toBeGreaterThan(81_000_00);
    expect(lost).toBeLessThan(82_500_00);

    saveGoal(ctx, { ...GOAL, id, accountIds: [saver, shares], oneOffs: [{ ...LAND, amountCents: -50_000_00, fromInvestments: true }] });
    const sold = runForecast(buildAssumptions(ctx, 12).assumptions);
    expect(sold.end.cashCents).toBe(before.end.cashCents);
    expect(before.end.investmentsCents - sold.end.investmentsCents).toBeGreaterThan(51_000_00);
    expect(sold.assumptions.join(' ')).toMatch(/Land -\$50,000\.00 on 01 Jun 2027, by selling investments/);

    // More than the investments are worth: they run out first, and cash covers the rest.
    saveGoal(ctx, { ...GOAL, id, accountIds: [saver, shares], oneOffs: [{ ...LAND, fromInvestments: true }] });
    const both = runForecast(buildAssumptions(ctx, 12).assumptions);
    expect(both.end.investmentsCents).toBe(0);
    expect(before.end.cashCents - both.end.cashCents).toBeGreaterThan(17_000_00);
    expect(before.end.cashCents - both.end.cashCents).toBeLessThan(20_000_00);
  });

  it('count the same withdrawal once when two goals share an account, and leave super out', async () => {
    const { ctx, saver, fund } = await setUp();
    saveGoal(ctx, { ...GOAL, name: 'A', accountIds: [saver], oneOffs: [LAND] });
    saveGoal(ctx, { ...GOAL, name: 'B', accountIds: [saver, fund], oneOffs: [LAND] });
    expect(plannedWithdrawals(ctx).oneOffs).toHaveLength(1);
    saveGoal(ctx, { ...GOAL, name: 'C', currentCents: 90_000_00, oneOffs: [LAND, LAND, { ...LAND, date: '2026-12-01' }] });
    expect(plannedWithdrawals(ctx).oneOffs).toHaveLength(3); // C holds its own money, twice; the past one is done
    saveGoal(ctx, { ...GOAL, name: 'Super only', accountIds: [fund], oneOffs: [LAND] });
    const built = buildAssumptions(ctx, 12);
    expect(built.assumptions.oneOffs).toHaveLength(3);
    expect(built.provenance.join(' ')).toMatch(/“Super only” are not included, because super is not part of this forecast/);
  });

  it('shows a changed withdrawal when snapshots are compared', async () => {
    const { ctx, saver } = await setUp();
    saveSnapshot(ctx, buildAssumptions(ctx, 12).assumptions, null, 'Before');
    saveGoal(ctx, { ...GOAL, accountIds: [saver], oneOffs: [LAND] });
    saveSnapshot(ctx, buildAssumptions(ctx, 12).assumptions, null, 'After');
    const byName = (n: string) => listSnapshots(ctx).find((s) => s.name === n)!.id;
    expect(compareSnapshots(ctx, byName('Before'), byName('After')).assumptionDifferences).toEqual([{ label: 'Planned one-off amounts', a: 'None', b: 'Land -$80,000.00 on 01 Jun 2027' }]);
  });
});

describe('investment and super balances that are out of date', () => {
  it('go by the last known value, not by later contributions', async () => {
    const { ctx, saver, shares, fund, contribution } = await setUp();
    expect(staleInvestmentBalances(ctx)).toEqual([]);
    ctx.db.run('DELETE FROM balance_snapshots');
    addBalance(ctx, fund, '2026-08-01', 200_000_00, 'manual', null);
    contribution(fund, '2026-12-15', 500_00);
    addBalance(ctx, saver, '2026-08-01', 100_00, 'manual', null);
    contribution(saver, '2026-12-15', 500_00);
    expect(staleInvestmentBalances(ctx).map((b) => [b.name, b.date, b.message])).toEqual([
      ['Shares', null, 'Shares has no balance yet, so it counts as $0.'],
      ['Fund', '2026-08-01', 'Fund was last updated on 01 Aug 2026, 145 days ago. Transactions since then are included, but not changes in market value.'],
    ]);
    // An ordinary account is up to date once its latest transactions are in.
    expect(listAccounts(ctx).find((a) => a.id === saver)!.balance).toMatchObject({ balanceCents: 600_00, stale: false, date: '2026-12-15' });
    expect(listAccounts(ctx).find((a) => a.id === fund)!.balance).toMatchObject({ balanceCents: 200_500_00, stale: true, date: '2026-12-15', valuedOn: '2026-08-01' });

    const warnings = dataWarnings(ctx).filter((w) => w.updateBalance);
    expect(warnings.map((w) => w.accountId)).toEqual([shares, fund]);
    saveGoal(ctx, { ...GOAL, accountIds: [saver, fund] });
    expect(listGoals(ctx)[0].accounts.map((a) => [a.name, a.outdated])).toEqual([['Saver', false], ['Fund', true]]);
    addBalance(ctx, fund, '2026-12-24', 210_000_00, 'manual', null);
    expect(staleInvestmentBalances(ctx).map((b) => b.name)).toEqual(['Shares']);
  });

  it('wait as long as you choose, and warn in the forecast', async () => {
    const { ctx, shares } = await setUp();
    ctx.db.run("UPDATE balance_snapshots SET date = '2026-11-01'");
    expect(staleInvestmentBalances(ctx).map((b) => b.name).sort()).toEqual(['Fund', 'Shares']);
    expect(buildAssumptions(ctx, 12).warnings.join(' ')).toMatch(/Shares was last updated on 01 Nov 2026, 53 days ago\. The forecast starts from that figure\./);
    updateSettings(ctx, { staleBalanceDays: 92 });
    expect(staleInvestmentBalances(ctx)).toEqual([]);
    expect(listAccounts(ctx).find((a) => a.id === shares)!.balance!.stale).toBe(false);
  });
});

describe('goals made of parts', () => {
  const parts = [{ id: 'land', name: ' Land ', amountCents: 150_000_00, date: '2027-06-01' }, { id: '', name: 'Shed', amountCents: 50_000_00 }];

  it('saves the parts, checks they fit the target, and exports them', async () => {
    const { ctx, saver } = await setUp();
    const id = saveGoal(ctx, { ...GOAL, accountIds: [saver], parts });
    const g = listGoals(ctx)[0];
    expect(g.parts).toMatchObject([{ id: 'land', name: 'Land', date: '2027-06-01', paidOn: null }, { name: 'Shed', date: null }]);
    expect(g.parts[1].id).toBeTruthy();
    expect(g.outlook.restCents).toBe(300_000_00);
    expect(() => saveGoal(ctx, { ...GOAL, id, targetCents: 190_000_00, parts })).toThrow(/add up to \$200,000\.00, which is \$10,000\.00 more than the target/);
    expect(() => saveGoal(ctx, { ...GOAL, id, parts: [{ ...parts[0], name: ' ' }] })).toThrow(/Give each part/);
    expect(exportCsv(ctx, 'goals', { start: '2026-01-01', end: '2026-12-24' })).toMatch(/Land 150000\.00 by 2027-06-01; Shed 50000\.00/);
  });

  it('takes a part out of the forecast on the day the goal expects to pay for it', async () => {
    const { ctx, saver } = await setUp();
    const id = saveGoal(ctx, { ...GOAL, annualRatePercent: 0, accountIds: [saver], contributionCents: 5_000_00, parts });
    // $100,000 saved and $5,000 a month: the $150,000 is there ten months on, after its June date. The shed has no date, so stays.
    expect(plannedWithdrawals(ctx).oneOffs).toEqual([{ id: `goal-${id}-part-land`, date: '2027-10-24', amountCents: -150_000_00, label: 'Land', fromInvestments: undefined, source: 'Part of your goal “Later”' }]);
    // The same purchase planned in another goal for that account is one payment.
    saveGoal(ctx, { ...GOAL, name: 'Land only', accountIds: [saver], oneOffs: [{ ...LAND, amountCents: -150_000_00 }] });
    expect(plannedWithdrawals(ctx).oneOffs).toHaveLength(1);
  });

  it('keeps counting a part once it is paid for', async () => {
    const { ctx, saver } = await setUp();
    const id = saveGoal(ctx, { ...GOAL, accountIds: [saver], parts });
    expect(payGoalPart(ctx, id, 'land', '2026-12-22', 155_000_00)).toEqual({ targetCents: 500_000_00, targetRaisedCents: 0 });
    let g = listGoals(ctx)[0];
    expect(g.projection).toMatchObject({ savedCents: 255_000_00, paidCents: 155_000_00 });
    expect(g.awaitingBalance).toEqual(['Land']); // the balance of 20 December still has the money in it
    expect(plannedWithdrawals(ctx).oneOffs).toEqual([]);
    addBalance(ctx, saver, '2026-12-23', 5_000_00, 'manual', null);
    g = listGoals(ctx)[0];
    expect(g.awaitingBalance).toEqual([]);
    expect(g.projection).toMatchObject({ savedCents: 160_000_00, remainingCents: 340_000_00 });
    payGoalPart(ctx, id, 'land', null, 155_000_00);
    expect(listGoals(ctx)[0].projection.savedCents).toBe(5_000_00);
    expect(() => payGoalPart(ctx, id, 'land', '2027-01-01', 1)).toThrow(/up to today/);
    expect(() => payGoalPart(ctx, id, 'gone', '2026-12-01', 1)).toThrow(/no longer exists/);
  });

  it('takes the payment off an amount entered by hand, and raises a target it no longer fits', async () => {
    const { ctx } = await setUp();
    const id = saveGoal(ctx, { ...GOAL, targetCents: 200_000_00, currentCents: 180_000_00, parts });
    expect(payGoalPart(ctx, id, 'land', '2026-12-22', 160_000_00)).toEqual({ targetCents: 210_000_00, targetRaisedCents: 10_000_00 });
    expect(listGoals(ctx)[0]).toMatchObject({ currentCents: 20_000_00, targetCents: 210_000_00, projection: { savedCents: 180_000_00 } });
    payGoalPart(ctx, id, 'land', '2026-12-22', 150_000_00); // corrected
    expect(listGoals(ctx)[0].currentCents).toBe(30_000_00);
    payGoalPart(ctx, id, 'land', null, 150_000_00);
    expect(listGoals(ctx)[0].currentCents).toBe(180_000_00);
  });
});
