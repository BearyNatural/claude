import { describe, expect, it } from 'vitest';
import { testCtx } from '../helpers/ctx';
import { saveAccount } from '@main/services/core';
import { addManualTransaction, updateTransaction } from '@main/services/transactions';
import { budgetHistory, budgetReport, listBudgets, saveBudget } from '@main/services/budgeting';
import { suggestBudgetAmount, yearToPeriod } from '@domain/budget';

const YEAR = { start: '2025-12-25', end: '2026-12-24' };

async function setUp() {
  const ctx = await testCtx('2026-12-24');
  const acc = saveAccount(ctx, { name: 'Everyday', type: 'transaction' });
  const add = (date: string, cents: number, categoryId: string, description = `SHOP ${categoryId}`) => addManualTransaction(ctx, { accountId: acc, date, amountCents: cents, description, categoryId } as never).id;
  const history = (level: 'top' | 'leaf' = 'leaf', range = YEAR) => budgetHistory(ctx, range, level);
  const lines = (level?: 'top' | 'leaf', range?: typeof YEAR) => Object.fromEntries(history(level, range).lines.map((l) => [l.categoryId, l]));
  return { ctx, add, history, lines };
}

describe('budget amounts from actual spending', () => {
  it('lists every category money went to, with exactly what was spent over a full year', async () => {
    const { add, lines, history } = await setUp();
    add('2025-12-25', -10000, 'food.groceries');
    add('2026-06-10', -25055, 'food.groceries');
    add('2026-07-01', 5055, 'food.groceries'); // a refund
    add('2026-12-24', -96000, 'transport.registration');
    add('2026-05-05', -40000, 'investments.shares');
    add('2026-05-06', 500000, 'income.salary');
    expect(history().days).toBe(365);
    expect(Object.keys(lines()).sort()).toEqual(['food.groceries', 'investments.shares', 'transport.registration']);
    expect(lines()['food.groceries']).toMatchObject({ yearCents: 30000, transactionCount: 3 });
    expect(lines()['transport.registration'].yearCents).toBe(96000);
  });

  it('averages over the time there is data for, not the whole time asked for', async () => {
    const { add, history, lines } = await setUp();
    add('2026-10-01', -30000, 'food.groceries');
    add('2026-12-24', -30000, 'food.groceries');
    expect(history().range).toEqual({ start: '2026-10-01', end: '2026-12-24' });
    expect(lines()['food.groceries'].yearCents).toBe(Math.round((60000 * 365.25) / 85));
  });

  it('uses the latest 12 months of data, so every monthly bill is counted 12 times', async () => {
    const { ctx, add } = await setUp();
    // Imported up to 3 December only; paid on the 1st of each month since 2024.
    for (let i = 0; i < 24; i++) add(`${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`, -10000, 'utilities.internet');
    add('2026-12-03', -500, 'food.groceries');
    const h = budgetHistory(ctx, null, 'leaf');
    expect(h.range).toEqual({ start: '2025-12-04', end: '2026-12-03' });
    expect(h.lines.find((l) => l.categoryId === 'utilities.internet')).toMatchObject({ transactionCount: 12, yearCents: 120000 });
    // Quiet days at the start of a period still count as time covered.
    expect(budgetHistory(ctx, { start: '2026-01-15', end: '2026-06-30' }, 'leaf').range).toEqual({ start: '2026-01-15', end: '2026-06-30' });
  });

  it('counts a transaction once when a category and its subcategory both have spending', async () => {
    const { add, lines } = await setUp();
    add('2025-12-25', -1000, 'food');
    add('2026-12-24', -20000, 'food.groceries');
    expect(lines().food.yearCents).toBe(1000);
    expect(lines()['food.groceries'].yearCents).toBe(20000);
    const top = lines('top');
    expect(Object.keys(top)).toEqual(['food']);
    expect(top.food.yearCents).toBe(21000);
  });

  it('leaves one-off purchases out of the amount but still lists the category', async () => {
    const { ctx, add, lines } = await setUp();
    add('2025-12-25', -1000, 'food.groceries');
    updateTransaction(ctx, add('2026-12-24', -250000, 'shopping.gifts', 'SOFA SHOP'), { isOneOff: true } as never);
    const cat = Object.values(lines()).find((l) => l.oneOffCents > 0);
    expect(cat).toMatchObject({ yearCents: 0, oneOffCents: 250000 });
  });

  it('adds CPI, then rounds up to the size chosen', () => {
    expect(suggestBudgetAmount(123456, 3, 100)).toBe(127200); // $1,234.56 + 3% = $1,271.60
    expect(suggestBudgetAmount(123456, 3, 1000)).toBe(128000);
    expect(suggestBudgetAmount(123456, 3, 10000)).toBe(130000);
    expect(suggestBudgetAmount(100000, 0, 10000)).toBe(100000); // already round
    expect(suggestBudgetAmount(100000, 10, 1000)).toBe(110000); // no floating-point step up to $1,110
    expect(suggestBudgetAmount(0, 3, 1000)).toBe(0);
    expect(yearToPeriod(120000, 'monthly')).toBe(10000);
    expect(yearToPeriod(120000, 'annually')).toBe(120000);
  });

  it('saves the CPI and rounding with the budget, and tracks money put into savings', async () => {
    const { ctx, add } = await setUp();
    add('2026-12-02', -50000, 'savings.contributions');
    const id = saveBudget(ctx, { name: 'Year', method: 'historical', frequency: 'annually', increasePercent: 3.5, roundToCents: 10000, lines: [{ categoryId: 'savings.contributions', amountCents: 600000, basisCents: 575000 }] });
    expect(listBudgets(ctx)[0]).toMatchObject({ id, increasePercent: 3.5, roundToCents: 10000 });
    const r = budgetReport(ctx, id);
    expect(r.period.start).toBe('2026-07-01'); // an annual budget is shown by financial year
    expect(r.rows[0]).toMatchObject({ budgetCents: 600000, actualCents: 50000 });
  });
});
