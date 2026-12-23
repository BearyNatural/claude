import { describe, expect, it } from 'vitest';
import { testCtx } from '../helpers/ctx';
import { AppDatabase } from '@main/db/database';
import { MIGRATIONS, SCHEMA_VERSION, migrate } from '@main/db/schema';
import { addBalance, deleteAccount, listAccounts, saveAccount } from '@main/services/core';
import { deleteGoal, listGoals, saveGoal } from '@main/services/planning';
import { fillGoalFromAccounts, goalFieldsFromAccounts, savingsAccountsWithoutGoal } from '@domain/planning/goals';

// Fictional accounts and figures.
const GOAL = { id: '', name: 'Retirement', type: 'retirement', targetCents: 10000000, currentCents: 0, contributionCents: 0, contributionFrequency: 'monthly', annualRatePercent: 0 } as const;

async function setUp() {
  const ctx = await testCtx('2026-12-23');
  const saver = saveAccount(ctx, { name: 'Bonus Saver', type: 'high-interest-savings', interestRate: 4.75 });
  const pot = saveAccount(ctx, { name: 'Holiday pot', type: 'savings' });
  const td = saveAccount(ctx, { name: 'Rainy day TD', type: 'term-deposit' });
  saveAccount(ctx, { name: 'Everyday', type: 'transaction' });
  saveAccount(ctx, { name: 'Old saver', type: 'savings', status: 'closed' });
  addBalance(ctx, saver, '2026-11-30', 500000, 'imported', null);
  addBalance(ctx, td, '2026-09-30', 2025000, 'imported', null);
  return { ctx, saver, pot, td, waiting: () => savingsAccountsWithoutGoal(listAccounts(ctx), listGoals(ctx)).map((a) => a.name) };
}

describe('accounts under a savings goal', () => {
  it('lists open savings accounts until a goal covers them', async () => {
    const { ctx, saver, waiting } = await setUp();
    expect(waiting()).toEqual(['Bonus Saver', 'Holiday pot']);
    const id = saveGoal(ctx, { ...GOAL, accountIds: [saver] });
    expect(waiting()).toEqual(['Holiday pot']);
    deleteGoal(ctx, id);
    expect(waiting()).toEqual(['Bonus Saver', 'Holiday pot']);
  });

  it('adds the balances of several accounts together and follows them', async () => {
    const { ctx, saver, pot, td } = await setUp();
    const id = saveGoal(ctx, { ...GOAL, accountIds: [saver, td, saver] });
    const goal = () => listGoals(ctx).find((g) => g.id === id)!;
    expect(goal()).toMatchObject({ currentCents: 2525000, currentSource: '2 accounts added together' });
    expect(goal().accounts.map((a) => [a.name, a.balanceCents])).toEqual([['Bonus Saver', 500000], ['Rainy day TD', 2025000]]);
    expect(goal().projection.remainingCents).toBe(7475000);

    addBalance(ctx, saver, '2026-12-20', 600000, 'manual', null);
    expect(goal().currentCents).toBe(2625000);
    saveGoal(ctx, { ...GOAL, id, accountIds: [saver, td, pot] });
    expect(goal()).toMatchObject({ currentCents: 2625000, currentSource: '3 accounts added together; 1 has no balance yet' });
    saveGoal(ctx, { ...GOAL, id, accountIds: [td] });
    expect(goal().currentCents).toBe(2025000);
    expect(goal().currentSource).toMatch(/^Rainy day TD: /);

    deleteAccount(ctx, td);
    expect(goal()).toMatchObject({ accountIds: [], currentSource: 'Entered by you' });
    expect(() => saveGoal(ctx, { ...GOAL, id, accountIds: [td] })).toThrow(/no longer exists/);
    saveGoal(ctx, { ...GOAL, id, currentCents: 12300 });
    expect(goal().currentCents).toBe(12300);
  });

  it('suggests a name and an average rate, and keeps what was typed', () => {
    const a = { name: 'Saver A', interestRate: 4, balance: { balanceCents: 100000 } };
    const b = { name: 'Saver B', interestRate: 5, balance: { balanceCents: 300000 } };
    const c = { name: 'Saver C', interestRate: null, balance: null };
    expect(goalFieldsFromAccounts([a, b])).toEqual({ name: 'Saver A', annualRatePercent: 4.75 });
    expect(goalFieldsFromAccounts([a, c]).annualRatePercent).toBe(0); // one rate unknown: no made-up average
    expect(fillGoalFromAccounts({ name: '', annualRatePercent: 0 }, [a], [])).toEqual({ name: 'Saver A', annualRatePercent: 4 });
    expect(fillGoalFromAccounts({ name: 'Saver A', annualRatePercent: 4 }, [a, b], [a])).toEqual({ name: 'Saver A', annualRatePercent: 4.75 });
    expect(fillGoalFromAccounts({ name: 'New car', annualRatePercent: 3 }, [a, b], [a])).toEqual({ name: 'New car', annualRatePercent: 3 });
    expect(fillGoalFromAccounts({ name: 'Saver A', annualRatePercent: 4 }, [], [a])).toEqual({ name: '', annualRatePercent: 0 });
  });

  it('upgrades existing data: a goal that followed one account keeps it', async () => {
    const db = await AppDatabase.openMemory();
    for (const m of MIGRATIONS.filter((x) => x.version <= 2)) m.up(db);
    db.run("INSERT INTO meta(key, value) VALUES('schema_version', '2') ON CONFLICT(key) DO UPDATE SET value = '2'");
    db.run("INSERT INTO accounts(id, name, type, status, sort_order, created_at, updated_at) VALUES('acc', 'Bonus Saver', 'savings', 'active', 1, 'x', 'x')");
    const goal = (id: string, current: number, linked: string | null) => db.run(`INSERT INTO goals(id, name, type, target_cents, current_cents, contribution_cents, contribution_frequency, rate_percent, linked_account_id, created_at)
      VALUES(?, ?, 'custom', 100000, ?, 0, 'monthly', 0, ?, 'x')`, [id, id, current, linked]);
    goal('followed', 0, 'acc');
    goal('typed', 4200, null);
    goal('gone', 0, 'deleted-account');
    let copied = 0;
    expect(migrate(db, () => copied++)).toEqual({ from: 2, to: SCHEMA_VERSION });
    expect(copied).toBe(1); // a copy is taken first
    expect(db.all('SELECT goal_id, account_id FROM goal_accounts')).toEqual([{ goal_id: 'followed', account_id: 'acc' }]);
    expect(db.scalar("SELECT current_cents FROM goals WHERE id = 'typed'")).toBe(4200);
    expect(db.scalar('SELECT COUNT(*) FROM goals')).toBe(3);
  });
});
